import type { ListId, MainTabId, PicksId, TabId } from './lists.ts'
import type { EnrichField, MediaItem } from './media.ts'

export type ApiErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'bad_request'
  | 'rate_limited'
  | 'upstream_error'
  | 'feature_disabled'
  | 'not_found'
  | 'conflict'
  | 'internal'

export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: { code: ApiErrorCode; message: string } }

export interface PosterFillItem {
  tab: TabId
  title: string
  year: number | null
  because?: string
  needs: EnrichField[]
}

export interface PosterFillResult {
  tab: TabId
  titleKey: string
  becauseKey?: string
  poster: string | null
  creator: string | null
  franchise: string | null
  imdbRating: number | null
  written: Partial<Record<EnrichField, boolean>>
  missed: EnrichField[]
  outcome: 'ok' | 'partial' | 'not_found' | 'already_filled' | 'provider_error' | 'write_skipped'
  detail?: string
}

export interface ItemUpdateRequest {
  listId: ListId
  id: string
  title: string
  year: number | null
  status: string
  myRating: number | null
  notes?: string
  why?: string
  favourite?: boolean
}

export interface DeleteItemRequest {
  tab: MainTabId
  titleKey: string
}

export interface ItemUpdateResult {
  outcome: 'written' | 'not_found' | 'ambiguous' | 'invalid'
  updatedAt?: string
  finishedOn?: string | null
  detail?: string
}

export interface PickStatusRequest {
  picksId: PicksId
  title: string
  year: number | null
  because: string
  status: string
  expectedCurrent: string
}

export interface PickStatusResult {
  outcome: 'written' | 'not_found' | 'conflict' | 'ambiguous' | 'error'
  currentValue?: string
}

export interface DraftItemRequest {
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

export interface DraftItemResult {
  draft: ItemDraft
  alreadyInList: boolean
  warning?: string
}

export interface CreateItemRequest {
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
  force?: boolean
}

export interface CreateItemResult {
  item: MediaItem
}
