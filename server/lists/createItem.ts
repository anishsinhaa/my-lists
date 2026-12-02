import { z } from 'zod'
import { formatIstDay } from '../../src/lib/dates.js'
import { normalizeTitle, sanitizePosterUrl } from '../../src/lib/normalize.js'
import { MAIN_TAB_IDS, TAB_NAME, type MainTabId } from '../../src/types/lists.js'
import type { MediaItem } from '../../src/types/media.js'
import { resetListsCache } from '../sheets/cache.js'
import type { SheetsClient } from '../sheets/client.js'
import { buildColumnMap, MAIN_ALIASES, type ColumnMap, type MainField } from '../sheets/headers.js'
import { mapMainTab } from '../sheets/mapping.js'
import { withDateAdded } from './dateAdded.js'
import { validRating } from './updateItem.js'

const TABS = ['movies', 'series', 'anime', 'games', 'books'] as const

const ALLOWED: Record<MainTabId, readonly string[]> = {
  movies: ['In progress', 'Must watch', 'Want to', 'Maybe', 'Watched', 'Dropped'],
  series: ['In progress', 'Next season out', 'Waiting for next season', 'Rewatch from start', 'Paused', 'On hold', 'Want to', 'Maybe later', 'Watched', 'Dropped'],
  anime: ['In progress', 'Paused', 'Next season out', 'Waiting for next season', 'Rewatch from start', 'On hold', 'Want to', 'Maybe later', 'Watched', 'Dropped'],
  games: ['Playing', 'Replay from start', 'Paused', 'On hold', 'Want to', 'Played', 'Completed', 'Dropped'],
  books: ['Reading', 'On hold', 'Want to buy', 'Bought', 'Read'],
}

const createSchema = z.object({
  tab: z.enum(TABS),
  title: z.string().trim().min(1).max(300),
  year: z.number().int().min(1880).max(2100),
  genre: z.string().trim().max(300).optional(),
  status: z.string().trim().min(1).max(80),
  myRating: z.number().nullable().optional(),
  description: z.string().trim().min(1).max(4000),
  notes: z.string().trim().max(2000).optional(),
  poster: z.string().trim().max(500).nullable().optional(),
  creator: z.string().trim().max(300).nullable().optional(),
  franchise: z.string().trim().max(300).nullable().optional(),
  imdbRating: z.number().nullable().optional(),
  platform: z.string().trim().max(200).nullable().optional(),
  favourite: z.boolean().optional(),
})

export interface CreateItemInput {
  tab: MainTabId
  title: string
  year?: number | null
  genre?: string
  status: string
  myRating?: number | null
  description: string
  notes?: string
  poster?: string | null
  creator?: string | null
  franchise?: string | null
  imdbRating?: number | null
  platform?: string | null
  favourite?: boolean
}

export type CreateItemResult =
  | { outcome: 'created'; item: MediaItem }
  | { outcome: 'conflict' }
  | { outcome: 'invalid'; detail?: string }

export function readCreateInput(body: unknown): CreateItemInput | null {
  const parsed = createSchema.safeParse(body)
  if (!parsed.success) return null
  if (parsed.data.myRating != null && !validRating(parsed.data.myRating)) return null
  if (parsed.data.imdbRating != null && !validRating(parsed.data.imdbRating)) return null
  if (!(MAIN_TAB_IDS as readonly string[]).includes(parsed.data.tab)) return null
  return parsed.data
}

export function defaultStatus(tab: MainTabId): string {
  return tab === 'books' ? 'Want to buy' : 'Want to'
}

export function knownStatus(tab: MainTabId, status: string | undefined): string {
  if (status === undefined) return defaultStatus(tab)
  const known = ALLOWED[tab].find((entry) => entry.toLowerCase() === status.trim().toLowerCase())
  return known ?? defaultStatus(tab)
}

function cellText(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim()
}

function sheetText(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) return ''
  return /^[=+\-@]/.test(trimmed) ? `'${trimmed}` : trimmed
}

export function tabHasTitle(values: unknown[][], title: string): boolean {
  const key = normalizeTitle(title)
  if (key.length === 0) return false
  const map = buildColumnMap<MainField>(values[0] ?? [], MAIN_ALIASES)
  const titleIndex = map.index.title
  if (titleIndex === undefined) return false
  return values.slice(1).some((row) => normalizeTitle(cellText(row[titleIndex])) === key)
}

export async function titleInTab(client: SheetsClient, tab: MainTabId, title: string): Promise<boolean> {
  const [batch] = await client.batchGetValues([`'${TAB_NAME[tab]}'!A1:AZ3000`])
  return tabHasTitle(batch?.values ?? [], title)
}

function headerWidth(header: unknown[]): number {
  let last = 0
  header.forEach((cell, index) => {
    if (cellText(cell).length > 0) last = index + 1
  })
  return last
}

function updatedAtCell(now: Date): string {
  const [year, month, day] = formatIstDay(now).split('-')
  if (year === undefined || month === undefined || day === undefined) return formatIstDay(now)
  return `${day}/${month}/${year}`
}

function creatorColumn(tab: MainTabId, map: ColumnMap<MainField>): number | undefined {
  if (tab === 'books') {
    const author = map.extras.find((column) => column.header === 'author')
    if (author !== undefined) return author.index
  }
  return map.index.creator
}

function put(row: (string | number)[], index: number | undefined, value: string | number): void {
  if (index === undefined || index < 0 || index >= row.length) return
  row[index] = value
}

function putText(row: (string | number)[], index: number | undefined, value: string | null | undefined): void {
  const text = sheetText(value ?? '')
  if (text.length === 0) return
  put(row, index, text)
}

export async function createItem(client: SheetsClient, input: CreateItemInput, now = new Date()): Promise<CreateItemResult> {
  if (!(MAIN_TAB_IDS as readonly string[]).includes(input.tab)) return { outcome: 'invalid', detail: 'tab' }
  const status = ALLOWED[input.tab].find((entry) => entry.toLowerCase() === input.status.trim().toLowerCase())
  if (status === undefined) return { outcome: 'invalid', detail: 'status' }
  if (input.myRating != null && !validRating(input.myRating)) return { outcome: 'invalid', detail: 'rating' }
  if (input.imdbRating != null && !validRating(input.imdbRating)) return { outcome: 'invalid', detail: 'rating' }
  const title = input.title.trim()
  const description = input.description.trim()
  if (title.length === 0) return { outcome: 'invalid', detail: 'title' }
  if (typeof input.year !== 'number' || !Number.isInteger(input.year) || input.year < 1880 || input.year > 2100) return { outcome: 'invalid', detail: 'year' }
  if (description.length === 0) return { outcome: 'invalid', detail: 'description' }
  const [batch] = await client.batchGetValues([`'${TAB_NAME[input.tab]}'!A1:AZ3000`])
  const values = batch?.values ?? []
  const header = values[0] ?? []
  const map = buildColumnMap<MainField>(header, MAIN_ALIASES)
  if (map.index.title === undefined || map.index.status === undefined) return { outcome: 'invalid', detail: 'missing_column' }
  if (tabHasTitle(values, title)) return { outcome: 'conflict' }
  const width = headerWidth(header)
  const row: (string | number)[] = Array.from({ length: width }, () => '')
  putText(row, map.index.title, title)
  put(row, map.index.status, status)
  if (typeof input.year === 'number') put(row, map.index.year, input.year)
  putText(row, map.index.genre, input.genre)
  putText(row, map.index.why, description)
  putText(row, map.index.notes, input.notes)
  putText(row, map.index.poster, sanitizePosterUrl(input.poster))
  putText(row, creatorColumn(input.tab, map), input.creator)
  putText(row, map.index.franchise, input.franchise)
  if (input.tab === 'games') putText(row, map.index.platform, input.platform)
  if (typeof input.myRating === 'number') put(row, map.index.myRating, input.myRating)
  if (typeof input.imdbRating === 'number') put(row, map.index.imdbRating, input.imdbRating)
  if (input.favourite === true) put(row, map.index.favourite, 'Yes')
  if (map.index.updatedAt !== undefined) put(row, map.index.updatedAt, updatedAtCell(now))
  const stamped = withDateAdded(row, map, now)
  await client.appendValues(`'${TAB_NAME[input.tab]}'!A:AZ`, [stamped])
  resetListsCache()
  const item = mapMainTab(input.tab, [...values, stamped]).items.at(-1)
  if (item === undefined) return { outcome: 'invalid', detail: 'unmapped' }
  return { outcome: 'created', item }
}
