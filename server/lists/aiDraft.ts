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
  },
  required: ['tab', 'title', 'genre', 'creator', 'franchise', 'platform', 'description'],
}

export function readDraftInput(body: unknown): DraftRequest | null {
  const parsed = draftSchema.safeParse(body)
  return parsed.success ? parsed.data : null
}

function titleFromQuery(query: string): string {
  const stripped = stripTrailingYear(query).replace(/\s+(?:19|20)\d{2}$/u, '').trim()
  return stripped.length > 0 ? stripped : query.trim()
}

function prompt(query: string, tab: MainTabId | undefined): string {
  return [
    'You add one title to a personal list. Reply with JSON only.',
    `Query: ${query}`,
    `List hint: ${tab ?? 'auto'}`,
    'Rules:',
    '- tab is one of movies, series, anime, games, books. Use the list hint when it is not auto.',
    '- title is the official title, without a trailing year.',
    '- year is the release year, or null when unknown.',
    '- genre is a comma-separated string.',
    '- creator is the director, showrunner, studio, developer, or author. Use an empty string when unknown.',
    '- franchise is the series or universe, or an empty string.',
    '- platform is the main platform for a game, and an empty string for every other list.',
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
  return content.parts.map((part: unknown) => (typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string' ? part.text : '')).join('')
}

function parseGemini(raw: string): z.infer<typeof geminiSchema> | null {
  try {
    const parsed = geminiSchema.safeParse(JSON.parse(raw) as unknown)
    if (!parsed.success || parsed.data.title.trim().length === 0) return null
    return parsed.data
  } catch {
    return null
  }
}

async function askGemini(query: string, tab: MainTabId | undefined): Promise<{ ok: true; draft: z.infer<typeof geminiSchema> } | { ok: false; reason: 'off' | 'error' }> {
  const env = getEnv()
  if (env.GEMINI_API_KEY.trim().length === 0) return { ok: false, reason: 'off' }
  const timer = AbortSignal.timeout(12_000)
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: timer,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt(query, tab) }] }],
        generationConfig: { temperature: 0.4, responseMimeType: 'application/json', responseSchema: GEMINI_SCHEMA },
      }),
    })
    if (!response.ok) return { ok: false, reason: 'error' }
    const draft = parseGemini(textOf(await response.json() as unknown))
    return draft === null ? { ok: false, reason: 'error' } : { ok: true, draft }
  } catch {
    return { ok: false, reason: 'error' }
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

function warningFor(reason: 'off' | 'error', tabKnown: boolean): string {
  const lead = reason === 'off' ? 'AI drafting is off.' : 'The draft service did not respond.'
  const list = tabKnown ? '' : ' Pick the right list.'
  return `${lead}${list} Write the About note yourself.`
}

export async function aiDraft(client: SheetsClient, input: DraftRequest): Promise<DraftResult> {
  const asked = await askGemini(input.query, input.tab)
  const model = asked.ok ? asked.draft : null
  const tab = input.tab ?? model?.tab
  const knownTab = tab !== undefined
  const chosen: MainTabId = tab ?? 'movies'
  const title = model === null ? titleFromQuery(input.query) : model.title.trim()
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
    status: knownStatus(chosen, input.status),
  }
  if (model !== null || input.tab !== undefined) draft = overlay(draft, await lookup(draft.tab, draft))
  if (draft.tab !== 'games') draft = { ...draft, platform: '' }
  let alreadyInList = false
  try {
    alreadyInList = await titleInTab(client, draft.tab, draft.title)
  } catch {
    alreadyInList = false
  }
  const warning = asked.ok ? undefined : warningFor(asked.reason, knownTab)
  return warning === undefined ? { draft, alreadyInList } : { draft, alreadyInList, warning }
}
