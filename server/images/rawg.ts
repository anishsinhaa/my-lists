import { stripTrailingYear } from '../../src/lib/normalize.js'
import { getEnv } from '../config/env.js'
import { fetchJson } from './http.js'
import { looseTitleHit } from './loose.js'
import { bestMatch } from './match.js'
import { logSample } from './samples.js'
import { Throttle } from './throttle.js'
import { rating, wants, type LooseHit, type PosterProvider } from './types.js'

const throttle = new Throttle(250)

export const rawg: PosterProvider = {
  id: 'rawg',
  async lookup(query, signal) {
    const title = stripTrailingYear(query.title)
    const params = new URLSearchParams({ search: title, page_size: '5', key: getEnv().RAWG_API_KEY })
    const body = await throttle.run(() => fetchJson(`https://api.rawg.io/api/games?${params.toString()}`, { signal }))
    const results = Array.isArray((body as { results?: unknown[] }).results) ? (body as { results: unknown[] }).results : []
    logSample('rawg', results[0] ?? body)
    const candidates = results.map((entry) => {
      const row = typeof entry === 'object' && entry !== null ? entry as Record<string, unknown> : {}
      const released = typeof row.released === 'string' ? Number(row.released.slice(0, 4)) : null
      return { title: typeof row.name === 'string' ? row.name : '', year: Number.isFinite(released) ? released : null, row }
    })
    const chosen = bestMatch({ ...query, title }, candidates) ?? (query.year === null ? null : bestMatch({ ...query, title, year: null }, candidates))
    if (chosen === null) return null
    const row = chosen.item.row
    const match = { sourceId: String(row.id ?? chosen.item.title), confidence: chosen.confidence, ...(typeof chosen.item.year === 'number' ? { year: chosen.item.year } : {}) }
    if (wants(query, 'poster') && typeof row.background_image === 'string') Object.assign(match, { poster: row.background_image })
    if (wants(query, 'imdbRating')) {
      const metacritic = typeof row.metacritic === 'number' ? rating(row.metacritic / 10) : undefined
      const fallback = typeof row.rating === 'number' && typeof row.ratings_count === 'number' && row.ratings_count >= 20 ? rating(row.rating * 2) : undefined
      const value = metacritic ?? fallback
      if (value !== undefined) Object.assign(match, { imdbRating: value })
    }
    return match
  },
  async loose(query, signal) {
    const title = stripTrailingYear(query.title)
    const params = new URLSearchParams({ search: title, page_size: '5', key: getEnv().RAWG_API_KEY })
    const body = await throttle.run(() => fetchJson(`https://api.rawg.io/api/games?${params.toString()}`, { signal }))
    const results = Array.isArray((body as { results?: unknown[] }).results) ? (body as { results: unknown[] }).results : []
    const candidates = results.map((entry) => {
      const row = typeof entry === 'object' && entry !== null ? entry as Record<string, unknown> : {}
      const released = typeof row.released === 'string' ? Number(row.released.slice(0, 4)) : null
      const genres = Array.isArray(row.genres) ? row.genres.flatMap((genre) => {
        const name = typeof genre === 'object' && genre !== null ? (genre as { name?: unknown }).name : undefined
        return typeof name === 'string' && name.length > 0 ? [name] : []
      }) : []
      return { title: typeof row.name === 'string' ? row.name : '', year: Number.isFinite(released) ? released : null, row, genres }
    })
    const chosen = looseTitleHit(title, candidates)
    if (chosen === null || chosen.title.length === 0) return null
    const hit: LooseHit = { title: chosen.title, year: chosen.year }
    if (chosen.genres.length > 0) hit.genre = chosen.genres.join(', ')
    if (typeof chosen.row.background_image === 'string') hit.poster = chosen.row.background_image
    const metacritic = typeof chosen.row.metacritic === 'number' ? rating(chosen.row.metacritic / 10) : undefined
    const fallback = typeof chosen.row.rating === 'number' && typeof chosen.row.ratings_count === 'number' && chosen.row.ratings_count >= 20 ? rating(chosen.row.rating * 2) : undefined
    const score = metacritic ?? fallback
    if (score !== undefined) hit.imdbRating = score
    if (typeof chosen.row.id === 'number') {
      try {
        const details = await throttle.run(() => fetchJson(`https://api.rawg.io/api/games/${chosen.row.id}?key=${encodeURIComponent(getEnv().RAWG_API_KEY)}`, { signal }))
        const developers = typeof details === 'object' && details !== null && Array.isArray((details as { developers?: unknown[] }).developers) ? (details as { developers: unknown[] }).developers : []
        const developer = developers.find((entry) => typeof entry === 'object' && entry !== null && typeof (entry as { name?: unknown }).name === 'string') as { name: string } | undefined
        if (developer !== undefined) hit.creator = developer.name
      } catch {
        return hit
      }
    }
    return hit
  },
}
