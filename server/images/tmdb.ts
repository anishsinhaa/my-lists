import { stripTrailingYear } from '../../src/lib/normalize.js'
import { looseTitleHit } from './loose.js'
import { bestMatch, onlyCandidate, scoreMatch } from './match.js'
import { authHeaders, fetchJson, omdbKey } from './http.js'
import { omdbRating } from './omdb.js'
import { logSample } from './samples.js'
import { Throttle } from './throttle.js'
import { wants, type LooseHit, type PosterLookup, type PosterMatch, type PosterProvider } from './types.js'

const tmdbThrottle = new Throttle(120)
const omdbThrottle = new Throttle(250)

function yearOf(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const year = Number(value.slice(0, 4))
  return Number.isFinite(year) ? year : null
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

function posterUrl(path: string): string | undefined {
  if (!path.startsWith('/')) return undefined
  return `https://image.tmdb.org/t/p/w500${path}`
}

interface Candidate {
  title: string
  originalTitle: string
  year: number | null
  id: number
  posterPath: string
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function withBestTitle(wanted: PosterLookup, candidates: Candidate[]): Candidate[] {
  return candidates.map((candidate) => {
    if (candidate.originalTitle.length === 0) return candidate
    const originalScore = scoreMatch(wanted, { title: candidate.originalTitle, year: candidate.year })
    return originalScore > scoreMatch(wanted, candidate) ? { ...candidate, title: candidate.originalTitle } : candidate
  })
}

async function searchOnce(kind: 'movie' | 'tv', title: string, year: number | null, signal?: AbortSignal): Promise<Candidate[]> {
  const params = new URLSearchParams({ query: title })
  if (year !== null) params.set(kind === 'movie' ? 'year' : 'first_air_date_year', String(year))
  const body = await tmdbThrottle.run(() => fetchJson(`https://api.themoviedb.org/3/search/${kind}?${params.toString()}`, { headers: authHeaders(), signal }))
  const results = Array.isArray(record(body).results) ? record(body).results as unknown[] : []
  logSample(`tmdb.search.${kind}`, results[0] ?? body)
  return results.map((entry) => {
    const row = record(entry)
    const name = kind === 'movie' ? row.title : row.name
    const original = kind === 'movie' ? row.original_title : row.original_name
    return {
      title: text(name),
      originalTitle: text(original),
      year: yearOf(kind === 'movie' ? row.release_date : row.first_air_date),
      id: typeof row.id === 'number' ? row.id : 0,
      posterPath: text(row.poster_path),
    }
  })
}

async function search(kind: 'movie' | 'tv', query: PosterLookup, signal?: AbortSignal): Promise<PosterMatch | null> {
  const title = stripTrailingYear(query.title)
  const wanted = { ...query, title }
  let candidates = withBestTitle(wanted, await searchOnce(kind, title, query.year, signal))
  let chosen = bestMatch(wanted, candidates) ?? onlyCandidate(wanted, candidates)
  if (chosen === null && query.year !== null) {
    candidates = withBestTitle(wanted, await searchOnce(kind, title, null, signal))
    chosen = bestMatch(wanted, candidates) ?? onlyCandidate(wanted, candidates)
  }
  if (chosen === null) return null
  const match: PosterMatch = { sourceId: String(chosen.item.id), confidence: chosen.confidence }
  if (typeof chosen.item.year === 'number') match.year = chosen.item.year
  const url = posterUrl(chosen.item.posterPath)
  if (wants(query, 'poster') && url !== undefined) match.poster = url
  const wantsRating = wants(query, 'imdbRating')
  const needsDetails = wants(query, 'creator') || wants(query, 'franchise') || wantsRating
  if (!needsDetails) return match
  const append = ['external_ids']
  if (kind === 'movie' && (wants(query, 'creator') || wants(query, 'franchise'))) append.unshift('credits')
  const details = record(await tmdbThrottle.run(() => fetchJson(`https://api.themoviedb.org/3/${kind}/${chosen.item.id}?append_to_response=${append.join(',')}`, { headers: authHeaders(), signal })))
  const external = record(details.external_ids)
  logSample(`tmdb.${kind}.details`, { id: details.id, title: details.title ?? details.name, poster_path: details.poster_path, imdb_id: details.imdb_id ?? null, external_ids: details.external_ids ?? null, vote_average: details.vote_average ?? null })
  if (kind === 'movie' && wants(query, 'creator')) {
    const crew = Array.isArray(record(details.credits).crew) ? record(details.credits).crew as unknown[] : []
    const director = crew.map(record).find((person) => person.job === 'Director')
    if (typeof director?.name === 'string') match.creator = director.name
  }
  if (kind === 'tv' && wants(query, 'creator')) {
    const created = Array.isArray(details.created_by) ? details.created_by as unknown[] : []
    const name = record(created[0]).name
    if (typeof name === 'string') match.creator = name
  }
  if (kind === 'movie' && wants(query, 'franchise')) {
    const name = record(details.belongs_to_collection).name
    if (typeof name === 'string') match.franchise = name.replace(/ collection$/i, '')
  }
  if (wantsRating) {
    const imdbId = [details.imdb_id, external.imdb_id].find((value): value is string => typeof value === 'string' && value.startsWith('tt'))
    logSample(`tmdb.${kind}.external_ids`, details.external_ids ?? null)
    logSample(`tmdb.${kind}.imdb_id`, imdbId ?? null)
    if (omdbKey().length === 0) logSample('omdb', { skipped: 'OMDB_API_KEY is empty' })
    else match.imdbRating = await omdbThrottle.run(() => omdbRating({ imdbId, title, year: query.year, type: kind === 'movie' ? 'movie' : 'series' }, signal))
  }
  return match
}

function genreText(details: Record<string, unknown>): string {
  const genres = Array.isArray(details.genres) ? details.genres : []
  return genres.map((entry) => text(record(entry).name)).filter((name) => name.length > 0).join(', ')
}

async function looseSearch(kind: 'movie' | 'tv', query: PosterLookup, signal?: AbortSignal): Promise<LooseHit | null> {
  const title = stripTrailingYear(query.title)
  const chosen = looseTitleHit(title, await searchOnce(kind, title, null, signal))
  if (chosen === null || chosen.title.length === 0) return null
  const hit: LooseHit = { title: chosen.title, year: chosen.year }
  const url = posterUrl(chosen.posterPath)
  if (url !== undefined) hit.poster = url
  if (chosen.id === 0) return hit
  try {
    const append = kind === 'movie' ? 'credits,external_ids' : 'external_ids'
    const details = record(await tmdbThrottle.run(() => fetchJson(`https://api.themoviedb.org/3/${kind}/${chosen.id}?append_to_response=${append}`, { headers: authHeaders(), signal })))
    const genres = genreText(details)
    if (genres.length > 0) hit.genre = genres
    if (kind === 'movie') {
      const crew = Array.isArray(record(details.credits).crew) ? record(details.credits).crew as unknown[] : []
      const director = crew.map(record).find((person) => person.job === 'Director')
      if (typeof director?.name === 'string') hit.creator = director.name
      const collection = text(record(details.belongs_to_collection).name).replace(/ collection$/i, '')
      if (collection.length > 0) hit.franchise = collection
    } else {
      const created = Array.isArray(details.created_by) ? details.created_by as unknown[] : []
      const name = record(created[0]).name
      if (typeof name === 'string') hit.creator = name
    }
    const external = record(details.external_ids)
    const imdbId = [details.imdb_id, external.imdb_id].find((value): value is string => typeof value === 'string' && value.startsWith('tt'))
    if (omdbKey().length > 0) {
      const score = await omdbThrottle.run(() => omdbRating({ imdbId, title: chosen.title, year: chosen.year, type: kind === 'movie' ? 'movie' : 'series' }, signal))
      if (score !== undefined) hit.imdbRating = score
    }
  } catch {
    return hit
  }
  return hit
}

export const tmdbMovies: PosterProvider = {
  id: 'tmdb',
  lookup: (query, signal) => search('movie', query, signal),
  loose: (query, signal) => looseSearch('movie', query, signal),
}
export const tmdbSeries: PosterProvider = {
  id: 'tmdb',
  lookup: (query, signal) => search('tv', query, signal),
  loose: (query, signal) => looseSearch('tv', query, signal),
}

function prefersMovie(query: PosterLookup): boolean {
  return query.genres?.some((genre) => genre.toLowerCase() === 'movie') === true
}

export const tmdbAnime: PosterProvider = {
  id: 'tmdb',
  async lookup(query, signal) {
    const [tv, movie] = await Promise.all([search('tv', query, signal), search('movie', query, signal)])
    if (tv === null) return movie
    if (movie === null) return tv
    if (movie.confidence > tv.confidence) return movie
    if (tv.confidence > movie.confidence) return tv
    return prefersMovie(query) ? movie : tv
  },
  async loose(query, signal) {
    return (await looseSearch('tv', query, signal)) ?? (await looseSearch('movie', query, signal))
  },
}
