import type { CreateItemRequest, CreateItemResult, DraftItemRequest, DraftItemResult, ItemUpdateRequest, ItemUpdateResult } from '@/types/api'
import { apiFetch } from '@/services/http/apiFetch'

export function saveItem(body: ItemUpdateRequest): Promise<ItemUpdateResult> {
  return apiFetch<ItemUpdateResult>('/api/lists/item', { method: 'POST', body: JSON.stringify(body) })
}

export function draftItem(body: DraftItemRequest): Promise<DraftItemResult> {
  return apiFetch<DraftItemResult>('/api/lists', { method: 'POST', body: JSON.stringify({ action: 'draft', ...body }) })
}

export function createItem(body: CreateItemRequest): Promise<CreateItemResult> {
  return apiFetch<CreateItemResult>('/api/lists', { method: 'POST', body: JSON.stringify({ action: 'create', ...body }) })
}
