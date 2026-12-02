import { z } from 'zod'
import { parseYear } from '../../src/lib/dates.js'
import { normalizeTitle, sanitizePosterUrl, splitGenres, stripTrailingYear } from '../../src/lib/normalize.js'
import type { MainTabId } from '../../src/types/lists.js'
import { getEnv } from '../config/env.js'
import { providerFor } from '../images/resolve.js'
import type { LooseHit, PosterLookup, PosterMatch } from '../images/types.js'
import type { SheetsClient } from '../sheets/client.js'
import { knownStatus, titleInTab } from './createItem.js'
import { validRating } from './updateItem.js'

const TABS = ['movies', 'series', 'anime', 'games', 'books'] as const

const draftSchema = z.object({
  query: z.string().trim().min(1).max(300),
  tab: z.enum(TABS).optional(),
  status: z.string().trim().max(80).optional(),
})

const geminiSchema = z.object({
  tab: z.enum(TABS),
  title: z.string(),
  year: z.number().int().nullable().optional(),
  genre: z.string().optional().default(''),
  creator: z.string().optional().default(''),
  franchise: z.string().optional().default(''),
  platform: z.string().optional().default(''),
  description: z.string().optional().default(''),
  status: z.string().optional().default(''),
  myRating: z.number().nullable().optional(),
  notes: z.string().optional().default(''),
})

export interface DraftRequest {
  query: string
  tab?: MainTabId
  status?: string
}

export interface ItemDraft {
  tab: MainTabId
  title: string
  year: number | null
  genre: string
  creator: string
  franchise: string
  platform: string
  description: string
  poster: string | null
  imdbRating: number | null
  myRating: number | null
  notes: string
  status: string
}

export interface DraftResult {
  draft: ItemDraft
  alreadyInList: boolean
  warning?: string
}

const GEMINI_SCHEMA = {
  type: 'OBJECT',
  properties: {
    tab: { type: 'STRING', enum: ['movies', 'series', 'anime', 'games', 'books'] },
    title: { type: 'STRING' },
    year: { type: 'INTEGER', nullable: true },
    genre: { type: 'STRING' },
    creator: { type: 'STRING' },
    franchise: { type: 'STRING' },
    platform: { type: 'STRING' },
    description: { type: 'STRING' },
    status: { type: 'STRING' },
    myRating: { type: 'NUMBER', nullable: true },
    notes: { type: 'STRING' },
  },
  required: ['tab', 'title', 'genre', 'creator', 'franchise', 'platform', 'description', 'status', 'notes'],
}

export function readDraftInput(body: unknown): DraftRequest | null {
  const parsed = draftSchema.safeParse(body)
  return parsed.success ? parsed.data : null
}

const DEFAULT_MODEL = 'gemini-3.5-flash-lite'
const RETRY_MODEL = 'gemini-flash-latest'

export interface ParsedAddQuery {
  title: string
  tab?: MainTabId
  status: string
  myRating: number | null
}

function inferTab(query: string): MainTabId | undefined {
  const text = query.toLowerCase()
  if (/\banimes?\b/.test(text)) return 'anime'
  if (/\b(?:series|shows?|tv)\b/.test(text)) return 'series'
  if (/\b(?:games?|ps5|xbox|switch|steam)\b/.test(text)) return 'games'
  if (/\b(?:books?|novels?)\b/.test(text)) return 'books'
  if (/\b(?:movies?|films?)\b/.test(text)) return 'movies'
  if (/\bplaying\b/.test(text)) return 'games'
  if (/\b(?:read|reading)\b/.test(text)) return 'books'
  return undefined
}

function statusPhrase(query: string): string {
  const text = query.toLowerCase()
  const rules: Array<[RegExp, string]> = [
    [/\bwant to\b/, 'want to'],
    [/\bwanna\b/, 'want to'],
    [/\bfinished\b/, 'finished'],
    [/\bwatched\b/, 'watched'],
    [/\bwatching\b/, 'watching'],
    [/\bplaying\b/, 'playing'],
    [/\bplayed\b/, 'played'],
    [/\breading\b/, 'reading'],
    [/\bread\b/, 'read'],
    [/\bwatch\b/, 'want to'],
  ]
  for (const [pattern, word] of rules) if (pattern.test(text)) return word
  return ''
}

function takeRating(text: string): { text: string; myRating: number | null } {
  let found: number | null = null
  const next = text.replace(/\b(10(?:\.\d+)?|\d+\.\d+|\d+)\b/g, (token) => {
    if (found !== null) return token
    const value = Number(token)
    const ratingLike = token.includes('.') || value >= 6
    if (!ratingLike || value < 0 || value > 10 || !validRating(value)) return token
    found = Math.round(value * 10) / 10
    return ' '
  })
  return { text: next, myRating: found }
}

export function parseAddQuery(query: string): ParsedAddQuery {
  const bare = stripTrailingYear(query).replace(/\s+(?:19|20)\d{2}$/u, '').trim()
  const rated = takeRating(bare)
  const tab = inferTab(query)
  const noise = /\b(?:want to(?: buy)?|wanna|watching|watched|watch|finished|playing|played|reading|read|movies?|films?|series|shows?|tv|animes?|games?|books?|novels?)\b/gi
  const title = rated.text.replace(noise, ' ').replace(/\s+/g, ' ').trim()
  return {
    title: title.length > 0 ? title : bare.length > 0 ? bare : query.trim(),
    ...(tab !== undefined ? { tab } : {}),
    status: mentionedStatus(tab ?? 'movies', statusPhrase(query)),
    myRating: rated.myRating,
  }
}

function prompt(query: string, tab: MainTabId | undefined): string {
  return [
    'You add one title to a personal list. The query is freeform: words can arrive in any order. Reply with JSON only.',
    `Query: ${query}`,
    `List hint: ${tab ?? 'auto'}`,
    'Examples:',
    '- "dune 2 want to movie" -> title "Dune: Part Two", tab movies, status "Want to", myRating null, notes "".',
    '- "finished severance 9.2 series" -> title "Severance", tab series, status "Watched", myRating 9.2, notes "".',
    '- "playing elden ring pc" -> title "Elden Ring", tab games, status "Playing", platform "PC", myRating null, notes "".',
    '- "read atomic habits" -> title "Atomic Habits", tab books, status "Read", myRating null, notes "".',
    'Rules:',
    '- tab is one of movies, series, anime, games, books. Use the list hint when it is not auto.',
    '- title is the official title. Resolve shorthand and nicknames (for example "dune 2" is "Dune: Part Two"). Do not leave a trailing year on the title.',
    '- year is the release year, or null when unknown.',
    '- genre is a comma-separated string.',
    '- creator is the director, showrunner, studio, developer, or author. Use an empty string when unknown.',
    '- franchise is the series or universe, or an empty string.',
    '- platform is the platform named for a game (PC, PS5, Xbox, Switch), and an empty string for every other list or when none was named.',
    '- status is the stored list value when the query mentions one, otherwise "". movies, series, and anime use Want to, In progress, Watched, or Dropped. games use Want to, Playing, Played, or Dropped. books use Want to buy, Reading, or Read. "finished" is Watched, Played, or Read for the chosen list. "playing" is Playing for a game and In progress otherwise.',
    '- myRating is a number from 0 to 10 with at most one decimal when the query states a score, otherwise null.',
    '- notes is a short personal note only when the query includes one, otherwise "".',
    '- description is the About note: 25 to 30 words, a brief spoiler-free plot hook plus why it is interesting or worth being on the list. Never mention the director, creator, author, or network name.',
    '- Match this tone: "Strangers get trapped in an eerie town they can\'t leave, where smiling creatures hunt anyone outside after dark—gripping survival horror with a mystery that keeps escalating."',
  ].join('\n')
}

function textOf(body: unknown): string {
  if (typeof body !== 'object' || body === null || !('candidates' in body) || !Array.isArray(body.candidates)) return ''
  const first = body.candidates[0]
  if (typeof first !== 'object' || first === null || !('content' in first)) return ''
  const content = first.content
  if (typeof content !== 'object' || content === null || !('parts' in content) || !Array.isArray(content.parts)) return ''
  return content.parts.map((part: unknown) => {
    if (typeof part !== 'object' || part === null) return ''
    if ('thought' in part && part.thought === true) return ''
    return 'text' in part && typeof part.text === 'string' ? part.text : ''
  }).join('')
}

function jsonText(raw: string): string {
  const trimmed = raw.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  return (fenced?.[1] ?? trimmed).trim()
}

function parseGemini(raw: string): z.infer<typeof geminiSchema> | null {
  try {
    const parsed = geminiSchema.safeParse(JSON.parse(jsonText(raw)) as unknown)
    if (!parsed.success || parsed.data.title.trim().length === 0) return null
    return parsed.data
  } catch {
    return null
  }
}

type GeminiOutcome =
  | { ok: true; draft: z.infer<typeof geminiSchema> }
  | { ok: false; reason: 'off' | 'timeout' | 'http' | 'parse'; detail: string }

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

function generationConfig(model: string): { temperature: number; responseMimeType: string; responseSchema: typeof GEMINI_SCHEMA; thinkingConfig?: { thinkingBudget: number } } {
  const config: { temperature: number; responseMimeType: string; responseSchema: typeof GEMINI_SCHEMA; thinkingConfig?: { thinkingBudget: number } } = {
    temperature: 0.4,
    responseMimeType: 'application/json',
    responseSchema: GEMINI_SCHEMA,
  }
  if (model.startsWith('gemini-2.5')) config.thinkingConfig = { thinkingBudget: 0 }
  return config
}

async function generate(model: string, query: string, tab: MainTabId | undefined, key: string): Promise<Response> {
  return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt(query, tab) }] }],
      generationConfig: generationConfig(model),
    }),
  })
}

async function askGemini(query: string, tab: MainTabId | undefined): Promise<GeminiOutcome> {
  const env = getEnv()
  const key = env.GEMINI_API_KEY.trim()
  if (key.length === 0) return { ok: false, reason: 'off', detail: 'AI drafting is off.' }
  const model = env.GEMINI_MODEL.trim() || DEFAULT_MODEL
  try {
    let response = await generate(model, query, tab, key)
    if (response.status === 404 && model !== RETRY_MODEL) response = await generate(RETRY_MODEL, query, tab, key)
    if (!response.ok) return { ok: false, reason: 'http', detail: `AI lookup failed (HTTP ${response.status}).` }
    const draft = parseGemini(textOf(await response.json() as unknown))
    return draft === null ? { ok: false, reason: 'parse', detail: 'AI lookup failed (unreadable reply).' } : { ok: true, draft }
  } catch (error) {
    if (isTimeout(error)) return { ok: false, reason: 'timeout', detail: 'AI lookup timed out.' }
    return { ok: false, reason: 'http', detail: 'AI lookup failed (network).' }
  }
}

function filled(value: string | undefined): string {
  return value?.trim() ?? ''
}

function overlay(base: ItemDraft, match: PosterMatch | null): ItemDraft {
  if (match === null) return base
  const creator = filled(match.creator)
  const franchise = filled(match.franchise)
  return {
    ...base,
    poster: sanitizePosterUrl(match.poster) ?? base.poster,
    creator: creator.length > 0 ? creator : base.creator,
    franchise: franchise.length > 0 ? franchise : base.franchise,
    year: typeof match.year === 'number' ? parseYear(match.year) ?? base.year : base.year,
    imdbRating: typeof match.imdbRating === 'number' && validRating(match.imdbRating) ? match.imdbRating : base.imdbRating,
  }
}

function lookupQuery(title: string, draft: Pick<ItemDraft, 'year' | 'creator' | 'genre' | 'tab'>): PosterLookup {
  return {
    title,
    year: draft.year,
    author: draft.tab === 'books' && draft.creator.length > 0 ? draft.creator : undefined,
    genres: splitGenres(draft.genre),
    need: ['poster', 'creator', 'franchise', 'imdbRating'],
  }
}

async function lookup(tab: MainTabId, draft: ItemDraft): Promise<PosterMatch | null> {
  const provider = providerFor(tab)
  if (provider === null) return null
  try {
    return await provider.lookup(lookupQuery(draft.title, { ...draft, tab }), AbortSignal.timeout(8_000))
  } catch {
    return null
  }
}

function sourceLabel(id: 'tmdb' | 'rawg' | 'jikan' | 'openlibrary'): string {
  if (id === 'rawg') return 'RAWG'
  if (id === 'openlibrary') return 'Open Library'
  return 'TMDB'
}

function fromLookup(title: string, match: PosterMatch | null): LooseHit | null {
  if (match === null) return null
  return {
    title,
    year: typeof match.year === 'number' ? match.year : null,
    poster: match.poster,
    creator: match.creator,
    franchise: match.franchise,
    imdbRating: match.imdbRating,
  }
}

async function looseFill(tab: MainTabId | undefined, title: string): Promise<(LooseHit & { tab: MainTabId; source: string }) | null> {
  const tabs: MainTabId[] = tab === undefined ? ['movies', 'series', 'games'] : [tab]
  for (const candidate of tabs) {
    const provider = providerFor(candidate)
    if (provider === null) continue
    try {
      const signal = AbortSignal.timeout(8_000)
      const query = lookupQuery(title, { tab: candidate, year: null, creator: '', genre: '' })
      const hit = provider.loose !== undefined ? await provider.loose(query, signal) : fromLookup(title, await provider.lookup(query, signal))
      if (hit === null || hit.title.trim().length === 0) continue
      return { ...hit, tab: candidate, source: sourceLabel(provider.id) }
    } catch {
      continue
    }
  }
  return null
}

function applyLoose(base: ItemDraft, hit: LooseHit & { tab: MainTabId }): ItemDraft {
  const genre = hit.genre?.trim() ?? ''
  const creator = filled(hit.creator)
  const franchise = filled(hit.franchise)
  return {
    ...base,
    tab: hit.tab,
    title: hit.title.trim(),
    year: typeof hit.year === 'number' ? parseYear(hit.year) ?? base.year : base.year,
    genre: genre.length > 0 ? genre : base.genre,
    creator: creator.length > 0 ? creator : base.creator,
    franchise: franchise.length > 0 ? franchise : base.franchise,
    poster: sanitizePosterUrl(hit.poster) ?? base.poster,
    imdbRating: typeof hit.imdbRating === 'number' && validRating(hit.imdbRating) ? hit.imdbRating : base.imdbRating,
    platform: hit.tab === 'games' ? base.platform : '',
  }
}

function mentionedStatus(tab: MainTabId, raw: string): string {
  const text = raw.trim().toLowerCase()
  if (text.length === 0) return knownStatus(tab, undefined)
  if (tab === 'books') {
    if (text === 'read' || text === 'finished' || text === 'watched') return knownStatus(tab, 'Read')
    if (text === 'reading' || text === 'in progress' || text === 'playing') return knownStatus(tab, 'Reading')
    if (text.startsWith('want')) return knownStatus(tab, 'Want to buy')
  }
  if (tab === 'games') {
    if (text === 'playing' || text === 'in progress' || text === 'watching') return knownStatus(tab, 'Playing')
    if (text === 'completed') return knownStatus(tab, 'Completed')
    if (text === 'played' || text === 'finished' || text === 'watched') return knownStatus(tab, 'Played')
    if (text.startsWith('want')) return knownStatus(tab, 'Want to')
  }
  if (text === 'watched' || text === 'finished' || text === 'seen') return knownStatus(tab, 'Watched')
  if (text === 'playing' || text === 'watching' || text === 'in progress') return knownStatus(tab, 'In progress')
  if (text.startsWith('want')) return knownStatus(tab, 'Want to')
  if (text === 'dropped' || text === 'quit') return knownStatus(tab, 'Dropped')
  if (text === 'paused') return knownStatus(tab, 'Paused')
  if (text === 'on hold') return knownStatus(tab, 'On hold')
  return knownStatus(tab, raw)
}

function ratingFrom(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !validRating(value)) return null
  return Math.round(value * 10) / 10
}

function warningFor(detail: string): string {
  return `${detail} Write the About note yourself.`
}

export async function aiDraft(client: SheetsClient, input: DraftRequest): Promise<DraftResult> {
  const parsed = parseAddQuery(input.query)
  const asked = await askGemini(input.query, input.tab)
  const model = asked.ok ? asked.draft : null
  const chosen: MainTabId = input.tab ?? model?.tab ?? parsed.tab ?? 'movies'
  const explicit = input.status !== undefined && input.status.trim().length > 0 ? input.status : ''
  const modelStatus = model !== null && model.status.trim().length > 0 ? model.status : ''
  const statusText = explicit.length > 0 ? explicit : modelStatus.length > 0 ? modelStatus : statusPhrase(input.query)
  let draft: ItemDraft = {
    tab: chosen,
    title: model === null ? parsed.title : model.title.trim(),
    year: model === null ? parseYear(input.query) : parseYear(model.year),
    genre: model === null ? '' : model.genre.trim(),
    creator: model === null ? '' : model.creator.trim(),
    franchise: model === null ? '' : model.franchise.trim(),
    platform: chosen === 'games' && model !== null ? model.platform.trim() : '',
    description: model === null ? '' : model.description.trim(),
    poster: null,
    imdbRating: null,
    myRating: model === null ? parsed.myRating : ratingFrom(model.myRating),
    notes: model === null ? '' : model.notes.trim().slice(0, 2000),
    status: mentionedStatus(chosen, statusText),
  }
  let filledFrom: string | undefined
  if (model !== null) draft = overlay(draft, await lookup(draft.tab, draft))
  else {
    const hit = await looseFill(input.tab ?? parsed.tab, parsed.title)
    if (hit !== null) {
      draft = applyLoose(draft, hit)
      filledFrom = hit.source
    }
  }
  draft = { ...draft, status: mentionedStatus(draft.tab, statusText), platform: draft.tab === 'games' ? draft.platform : '' }
  let alreadyInList = false
  try {
    alreadyInList = await titleInTab(client, draft.tab, draft.title)
    if (!alreadyInList && normalizeTitle(parsed.title) !== normalizeTitle(draft.title)) alreadyInList = await titleInTab(client, draft.tab, parsed.title)
  } catch {
    alreadyInList = false
  }
  const warning = filledFrom !== undefined
    ? `AI note unavailable, details filled from ${filledFrom}. Check the title, then write the About note.`
    : asked.ok ? undefined : warningFor(asked.detail)
  return warning === undefined ? { draft, alreadyInList } : { draft, alreadyInList, warning }
}
