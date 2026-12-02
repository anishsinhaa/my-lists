import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SheetsClient } from '../../sheets/client.js'
import { aiDraft, parseAddQuery } from '../aiDraft.js'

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
    loose: async (query: { title: string }) => {
      if (query.title === 'Boom') throw new Error('down')
      if (query.title === 'dune 2') return { title: 'Dune: Part Two', year: 2024, poster: 'https://img.example/dune.jpg', creator: 'Denis Villeneuve', franchise: 'Dune', genre: 'Science Fiction', imdbRating: 8.5 }
      return { title: query.title, year: 1995, poster: 'https://img.example/heat.jpg', creator: 'Michael Mann', franchise: '', imdbRating: 8.3 }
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
  env.model = 'gemini-2.5-flash'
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
    expect(result.warning).toBe('AI note unavailable, details filled from TMDB. Check the title, then write the About note.')
  })

  it('looks up movies when auto-detect has no key', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'))
    const result = await aiDraft(sheet([]), { query: 'Severance' })
    expect(result.draft.tab).toBe('movies')
    expect(result.draft.creator).toBe('Michael Mann')
    expect(result.draft.poster).toBe('https://img.example/heat.jpg')
    expect(result.draft.year).toBe(1995)
    expect(result.warning).toBe('AI note unavailable, details filled from TMDB. Check the title, then write the About note.')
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
    expect(url).not.toContain('key=')
    expect(url).not.toContain('test-key')
    const init = vi.mocked(fetch).mock.calls[0]?.[1]
    const headers = init?.headers as { 'x-goog-api-key'?: string } | undefined
    expect(headers?.['x-goog-api-key']).toBe('test-key')
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { generationConfig?: { thinkingConfig?: { thinkingBudget?: number } } }
    expect(body.generationConfig?.thinkingConfig).toEqual({ thinkingBudget: 0 })
  })

  it('names the HTTP status when Gemini refuses, without the API key', async () => {
    env.key = 'test-key'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 429 }))
    const result = await aiDraft(sheet([]), { query: 'Boom', tab: 'series' })
    expect(result.warning).toMatch(/AI lookup failed \(HTTP 429\)/)
    expect(result.warning).not.toContain('test-key')
    expect(result.draft.tab).toBe('series')
  })

  it('cleans a freeform query down to the title, list, and status', () => {
    expect(parseAddQuery('dune 2 want to movie')).toEqual({ title: 'dune 2', tab: 'movies', status: 'Want to', myRating: null })
    expect(parseAddQuery('finished severance 9.2 series')).toEqual({ title: 'severance', tab: 'series', status: 'Watched', myRating: 9.2 })
    expect(parseAddQuery('severance 9')).toMatchObject({ title: 'severance', myRating: 9 })
  })

  it('retries a retired Gemini model once', async () => {
    env.key = 'test-key'
    env.model = 'gemini-3.5-flash-lite'
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('missing', { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ tab: 'movies', title: 'Dune: Part Two', year: 2024, genre: 'Science Fiction', creator: 'Someone', franchise: 'Dune', platform: '', description: 'A messiah rises on a desert world as empires fight over the spice that keeps space travel alive.', status: 'Want to', myRating: null, notes: '' }) }] } }],
      }), { status: 200 }))
    const result = await aiDraft(sheet([]), { query: 'dune 2 want to movie' })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const firstUrl = String(fetchSpy.mock.calls[0]?.[0])
    const secondUrl = String(fetchSpy.mock.calls[1]?.[0])
    expect(firstUrl).toContain('gemini-3.5-flash-lite')
    expect(firstUrl).not.toContain('key=')
    expect(secondUrl).toContain('gemini-flash-latest')
    const firstInit = fetchSpy.mock.calls[0]?.[1]
    const firstBody = JSON.parse(typeof firstInit?.body === 'string' ? firstInit.body : '{}') as { generationConfig?: { thinkingConfig?: unknown } }
    expect(firstBody.generationConfig?.thinkingConfig).toBeUndefined()
    const headers = firstInit?.headers
    expect(headers).toMatchObject({ 'x-goog-api-key': 'test-key' })
    expect(result.warning).toBeUndefined()
    expect(result.draft.title).toBe('Dune: Part Two')
  })

  it('uses the loose fallback title when Gemini is off', async () => {
    const result = await aiDraft(sheet(['dune 2']), { query: 'dune 2 want to movie' })
    expect(result.draft.title).toBe('Dune: Part Two')
    expect(result.draft.tab).toBe('movies')
    expect(result.draft.status).toBe('Want to')
    expect(result.draft.year).toBe(2024)
    expect(result.draft.creator).toBe('Denis Villeneuve')
    expect(result.alreadyInList).toBe(true)
    expect(result.warning).toBe('AI note unavailable, details filled from TMDB. Check the title, then write the About note.')
  })

  it('still returns a draft when the lookup fails', async () => {
    const result = await aiDraft(sheet([]), { query: 'Boom', tab: 'movies' })
    expect(result.draft.title).toBe('Boom')
    expect(result.draft.creator).toBe('')
    expect(result.draft.poster).toBeNull()
    expect(result.warning).toMatch(/Write the About note yourself/)
  })
})
