import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import handler from '../../../api/lists.js'
import { resetEnvCache } from '../../config/env.js'
import { signToken } from '../../auth/tokens.js'
import { resetListsCache } from '../../sheets/cache.js'

const state = vi.hoisted(() => ({ rows: [] as unknown[][] }))

vi.mock('../../sheets/client.js', () => ({
  createSheetsClient: () => ({
    async batchGetValues() {
      return [{ range: "'Movies'!A1:AZ3000", values: state.rows.map((row) => [...row]) }]
    },
    async batchUpdateValues() {
      throw new Error('create must not edit existing cells')
    },
    async deleteRow() {
      return undefined
    },
    async appendValues(_range: string, values: (string | number)[][]) {
      for (const row of values) state.rows.push([...row])
    },
  }),
}))

const HASH = '$2b$12$zigsia//994jEQvd8AlEG.HG8HoftXQK5eymy9HuJcIPFnSchQzEG'
const header = ['Title', 'Status', 'Updated at', 'Date added']

function useEnv(feature = 'true'): void {
  process.env.AUTH_USERNAME = 'anish'
  process.env.AUTH_PASSWORD_HASH = HASH
  process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-chars'
  process.env.JWT_EXPIRES_IN = '30d'
  process.env.GOOGLE_SHEET_ID = 'sheet'
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'bot@example.com'
  process.env.GOOGLE_PRIVATE_KEY = 'key'
  process.env.TMDB_READ_TOKEN = 'tmdb'
  process.env.RAWG_API_KEY = 'rawg'
  process.env.OPEN_LIBRARY_CONTACT = 'me@example.com'
  process.env.FEATURE_ADD = feature
  process.env.GEMINI_API_KEY = ''
  resetEnvCache()
}

afterEach(() => {
  resetEnvCache()
  resetListsCache()
})

function capture(): { res: VercelResponse; status: () => number; body: () => unknown } {
  const saved = { statusCode: 200, payload: undefined as unknown }
  const res = {
    status(code: number) {
      saved.statusCode = code
      return this
    },
    json(data: unknown) {
      saved.payload = data
    },
    setHeader() {
      return this
    },
  }
  return { res: res as unknown as VercelResponse, status: () => saved.statusCode, body: () => saved.payload }
}

const body = { action: 'create', tab: 'movies', title: 'Heat', year: 1995, status: 'Want to', description: 'A heist.' }

describe('POST /api/lists', () => {
  it('creates a row for the owner and rejects a duplicate', async () => {
    useEnv()
    state.rows = [header]
    const token = await signToken({ id: 'local', username: 'anish', role: 'owner', accountId: 'main' })
    const created = capture()
    await handler({ method: 'POST', headers: { authorization: `Bearer ${token.token}` }, body } as unknown as VercelRequest, created.res)
    expect(created.status()).toBe(201)
    const payload = created.body() as { ok: boolean; data: { item: { title: string; listId: string } } }
    expect(payload.ok).toBe(true)
    expect(payload.data.item.title).toBe('Heat')
    expect(payload.data.item.listId).toBe('movies')
    expect(state.rows[0]).toEqual(header)
    expect(state.rows[1]?.[0]).toBe('Heat')
    expect(state.rows[1]?.[1]).toBe('Want to')
    expect(state.rows[1]?.[2]).toMatch(/^\d{2}\/\d{2}\/\d{4}$/)
    const again = capture()
    await handler({ method: 'POST', headers: { authorization: `Bearer ${token.token}` }, body } as unknown as VercelRequest, again.res)
    expect(again.status()).toBe(409)
    expect(again.body()).toEqual({ ok: false, error: { code: 'conflict', message: 'Already in this list' } })
    expect(state.rows).toHaveLength(2)
  })

  it('rejects guests and a turned-off flag', async () => {
    useEnv()
    state.rows = [header]
    const missing = capture()
    await handler({ method: 'POST', headers: {}, body } as unknown as VercelRequest, missing.res)
    expect(missing.status()).toBe(401)
    const guest = await signToken({ id: 'guest', username: 'guest', role: 'guest', accountId: 'main' })
    const blocked = capture()
    await handler({ method: 'POST', headers: { authorization: `Bearer ${guest.token}` }, body } as unknown as VercelRequest, blocked.res)
    expect(blocked.status()).toBe(403)
    useEnv('false')
    const owner = await signToken({ id: 'local', username: 'anish', role: 'owner', accountId: 'main' })
    const off = capture()
    await handler({ method: 'POST', headers: { authorization: `Bearer ${owner.token}` }, body } as unknown as VercelRequest, off.res)
    expect(off.status()).toBe(404)
    expect(state.rows).toEqual([header])
  })
})
