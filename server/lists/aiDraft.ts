import { z } from 'zod'
import { parseYear } from '../../src/lib/dates.js'
import { sanitizePosterUrl, splitGenres, stripTrailingYear } from '../../src/lib/normalize.js'
import type { MainTabId } from '../../src/types/lists.js'
import { getEnv } from '../config/env.js'
import { providerFor } from '../images/resolve.js'
import type { PosterMatch } from '../images/types.js'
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

function titleFromQuery(query: string): string {
  const stripped = stripTrailingYear(query).replace(/\s+(?:19|20)\d{2}$/u, '').trim()
  const noise = /\b(?:want to(?: buy| watch| play| read)?|in progress|finished|watched|played|playing|reading|read|dropped|paused|on hold|movies?|films?|series|shows?|animes?|games?|books?|novels?|pc|ps5|xbox|switch)\b/gi
  const cleaned = stripped.replace(noise, ' ').replace(/\b\d+\.\d\b/g, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned.length > 0) return cleaned
  return stripped.length > 0 ? stripped : query.trim()
}

function inferTab(query: string): MainTabId {
  const text = query.toLowerCase()
  if (/\banimes?\b/.test(text)) return 'anime'
  if (/\b(?:series|shows?|tv)\b/.test(text)) return 'series'
  if (/\b(?:games?|ps5|xbox|switch|steam)\b/.test(text)) return 'games'
  if (/\b(?:books?|novels?)\b/.test(text)) return 'books'
  if (/\b(?:movies?|films?)\b/.test(text)) return 'movies'
  if (/\bplaying\b/.test(text)) return 'games'
  if (/\b(?:read|reading)\b/.test(text)) return 'books'
  return 'movies'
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

async function askGemini(query: string, tab: MainTabId | undefined): Promise<GeminiOutcome> {
  const env = getEnv()
  if (env.GEMINI_API_KEY.trim().length === 0) return { ok: false, reason: 'off', detail: 'AI drafting is off.' }
  const model = env.GEMINI_MODEL.trim() || 'gemini-2.5-flash'
  const timer = AbortSignal.timeout(15_000)
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: timer,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt(query, tab) }] }],
        generationConfig: {
          temperature: 0.4,
          responseMimeType: 'application/json',
          responseSchema: GEMINI_SCHEMA,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    })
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

async function lookup(tab: MainTabId, draft: ItemDraft): Promise<PosterMatch | null> {
  const provider = providerFor(tab)
  if (provider === null) return null
  try {
    return await provider.lookup({
      title: draft.title,
      year: draft.year,
      author: tab === 'books' && draft.creator.length > 0 ? draft.creator : undefined,
      genres: splitGenres(draft.genre),
      need: ['poster', 'creator', 'franchise', 'imdbRating'],
    }, AbortSignal.timeout(8_000))
  } catch {
    return null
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
  const asked = await askGemini(input.query, input.tab)
  const model = asked.ok ? asked.draft : null
  const chosen: MainTabId = input.tab ?? model?.tab ?? inferTab(input.query)
  const title = model === null ? titleFromQuery(input.query) : model.title.trim()
  const statusText = input.status !== undefined && input.status.trim().length > 0 ? input.status : model?.status ?? ''
  let draft: ItemDraft = {
    tab: chosen,
    title,
    year: model === null ? parseYear(input.query) : parseYear(model.year),
    genre: model === null ? '' : model.genre.trim(),
    creator: model === null ? '' : model.creator.trim(),
    franchise: model === null ? '' : model.franchise.trim(),
    platform: chosen === 'games' && model !== null ? model.platform.trim() : '',
    description: model === null ? '' : model.description.trim(),
    poster: null,
    imdbRating: null,
    myRating: model === null ? null : ratingFrom(model.myRating),
    notes: model === null ? '' : model.notes.trim().slice(0, 2000),
    status: mentionedStatus(chosen, statusText),
  }
  draft = overlay(draft, await lookup(draft.tab, draft))
  if (draft.tab !== 'games') draft = { ...draft, platform: '' }
  let alreadyInList = false
  try {
    alreadyInList = await titleInTab(client, draft.tab, draft.title)
  } catch {
    alreadyInList = false
  }
  const warning = asked.ok ? undefined : warningFor(asked.detail)
  return warning === undefined ? { draft, alreadyInList } : { draft, alreadyInList, warning }
}
