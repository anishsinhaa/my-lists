import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SheetsClient } from '../../sheets/client.js'
import { aiDraft } from '../aiDraft.js'

const env = vi.hoisted(() => ({ key: '', model: 'gemini-2.5-flash' }))

vi.mock('../../config/env.js', () => ({
  getEnv: () => ({ GEMINI_API_KEY: env.key, GEMINI_MODEL: env.model }),
}))

vi.mock('../../images/resolve.js', () => ({
  providerFor: () => ({
    id: 'tmdb',
    lookup: async (query: { title: string }) => {
      if (query.title === 'Boom') throw new Error('down')
      return { poster: 'https://img.example/heat.jpg', creator: 'Michael Mann', year: 1995, imdbRating: 8.3, sourceId: '1', confidence: 0.9 }
    },
  }),
}))

function sheet(titles: string[]): SheetsClient {
  return {
    async batchGetValues() {
      return [{ range: 'A1', values: [['Title'], ...titles.map((title) => [title])] }]
    },
    async batchUpdateValues() {
      return undefined
    },
    async appendValues() {
      return undefined
    },
    async deleteRow() {
      return undefined
    },
  }
}

afterEach(() => {
  env.key = ''
  vi.unstubAllGlobals()
})

describe('aiDraft', () => {
  it('fills from the title lookup when the AI key is empty', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    const result = await aiDraft(sheet([]), { query: 'Heat (1995)', tab: 'movies' })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(result.draft).toMatchObject({
      tab: 'movies',
      title: 'Heat',
      year: 1995,
      creator: 'Michael Mann',
      description: '',
      poster: 'https://img.example/heat.jpg',
      imdbRating: 8.3,
      status: 'Want to',
      platform: '',
    })
    expect(result.alreadyInList).toBe(false)
    expect(result.warning).toMatch(/AI drafting is off/)
    expect(result.warning).not.toMatch(/Pick the right list/)
  })

  it('looks up movies when auto-detect has no key', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    const result = await aiDraft(sheet([]), { query: 'Severance' })
    expect(result.draft.tab).toBe('movies')
    expect(result.draft.creator).toBe('Michael Mann')
    expect(result.draft.poster).toBe('https://img.example/heat.jpg')
    expect(result.draft.year).toBe(1995)
    expect(result.warning).toMatch(/AI drafting is off/)
  })

  it('keeps the model note and reports a title that is already listed', async () => {
    env.key = 'test-key'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ tab: 'series', title: 'Severance', year: 2022, genre: 'Thriller', creator: 'Someone', franchise: '', platform: '', description: 'Office workers uncover a buried life and the mystery keeps widening.' }) }] } }],
    }), { status: 200 }))
    const result = await aiDraft(sheet(['Severance']), { query: 'Severance' })
    expect(result.warning).toBeUndefined()
    expect(result.alreadyInList).toBe(true)
    expect(result.draft.description).toBe('Office workers uncover a buried life and the mystery keeps widening.')
    expect(result.draft.creator).toBe('Michael Mann')
    expect(result.draft.year).toBe(1995)
    expect(result.draft.tab).toBe('series')
    expect(result.draft.myRating).toBeNull()
    expect(result.draft.notes).toBe('')
    const url = String(vi.mocked(fetch).mock.calls[0]?.[0])
    expect(url).toContain('generativelanguage.googleapis.com')
    expect(url).toContain('gemini-2.5-flash')
    expect(url).not.toContain('undefined')
    const init = vi.mocked(fetch).mock.calls[0]?.[1]
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { generationConfig?: { thinkingConfig?: { thinkingBudget?: number } } }
    expect(body.generationConfig?.thinkingConfig).toEqual({ thinkingBudget: 0 })
  })

  it('names the HTTP status when Gemini refuses, without the API key', async () => {
    env.key = 'test-key'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 429 }))
    const result = await aiDraft(sheet([]), { query: 'Severance', tab: 'series' })
    expect(result.warning).toMatch(/AI lookup failed \(HTTP 429\)/)
    expect(result.warning).not.toContain('test-key')
    expect(result.draft.tab).toBe('series')
  })

  it('still returns a draft when the lookup fails', async () => {
    const result = await aiDraft(sheet([]), { query: 'Boom', tab: 'movies' })
    expect(result.draft.title).toBe('Boom')
    expect(result.draft.creator).toBe('')
    expect(result.draft.poster).toBeNull()
    expect(result.warning).toMatch(/Write the About note yourself/)
  })
})
