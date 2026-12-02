import type { VercelRequest, VercelResponse } from '@vercel/node'
import { getEnv } from '../../server/config/env.js'
import { resetListsCache } from '../../server/sheets/cache.js'
import { createSheetsClient } from '../../server/sheets/client.js'
import { deleteListItem } from '../../server/lists/deleteItem.js'
import { updateListItem, validRating, type ItemUpdate } from '../../server/lists/updateItem.js'
import { fail, methodGuard, ok } from '../../server/http/respond.js'
import { requireAccountOwner } from '../../server/auth/permissions.js'
import { LIST_IDS, MAIN_TAB_IDS, type MainTabId } from '../../src/types/lists.js'

function isUpdate(body: unknown): body is ItemUpdate {
  if (typeof body !== 'object' || body === null) return false
  const record = body as Record<string, unknown>
  const rating = record.myRating
  const note = record.notes ?? record.why
  const favourite = record.favourite
  return typeof record.listId === 'string' && (LIST_IDS as readonly string[]).includes(record.listId) && typeof record.id === 'string' && typeof record.title === 'string' && (typeof record.year === 'number' || record.year === null) && typeof record.status === 'string' && (rating === null || (typeof rating === 'number' && validRating(rating))) && (note === undefined || typeof note === 'string') && (favourite === undefined || typeof favourite === 'boolean')
}

function isDelete(body: unknown): body is { tab: MainTabId; titleKey: string } {
  if (typeof body !== 'object' || body === null) return false
  const record = body as Record<string, unknown>
  return record.action === 'delete' && typeof record.tab === 'string' && (MAIN_TAB_IDS as readonly string[]).includes(record.tab) && typeof record.titleKey === 'string' && record.titleKey.trim().length > 0
}

async function item(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!methodGuard(req, res, ['POST'])) return
  const record = typeof req.body === 'object' && req.body !== null ? req.body as Record<string, unknown> : null
  if (record?.action === 'delete') {
    if (!isDelete(req.body)) {
      fail(res, 'bad_request', 'Invalid delete', 400)
      return
    }
    const result = await deleteListItem(createSheetsClient(getEnv()), { tab: req.body.tab, titleKey: req.body.titleKey.trim() })
    if (result.outcome === 'not_found') {
      fail(res, 'not_found', 'That title is not on this list', 404)
      return
    }
    if (result.outcome === 'conflict') {
      fail(res, 'conflict', 'More than one row matches this title', 409)
      return
    }
    if (result.outcome === 'invalid') {
      fail(res, 'bad_request', 'Invalid delete', 400)
      return
    }
    ok(res, { ok: true })
    return
  }
  if (!isUpdate(req.body)) {
    fail(res, 'bad_request', 'Invalid item update', 400)
    return
  }
  const result = await updateListItem(createSheetsClient(getEnv()), req.body)
  if (result.outcome === 'written') resetListsCache()
  if (result.outcome === 'invalid') {
    fail(res, 'bad_request', result.detail ?? 'Invalid item update', 400)
    return
  }
  ok(res, result)
}

export default requireAccountOwner(item)
