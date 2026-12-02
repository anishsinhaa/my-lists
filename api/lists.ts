import type { VercelRequest, VercelResponse } from '@vercel/node'
import { getEnv } from '../server/config/env.js'
import { loadSettings, skippedPicks } from '../server/settings/store.js'
import { getCachedLists } from '../server/sheets/cache.js'
import { createSheetsClient } from '../server/sheets/client.js'
import { readAll } from '../server/sheets/readAll.js'
import { canEdit } from '../src/types/auth.js'
import { PICKS_IDS } from '../src/types/lists.js'
import type { ListsPayload } from '../src/types/media.js'
import { accountIdForRequest } from '../server/auth/permissions.js'
import { fail, methodGuard, ok } from '../server/http/respond.js'
import { withAuth } from '../server/http/withAuth.js'
import type { RequestContext } from '../server/http/types.js'
import { aiDraft, readDraftInput } from '../server/lists/aiDraft.js'
import { createItem, readCreateInput } from '../server/lists/createItem.js'

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null
}

async function postList(req: VercelRequest, res: VercelResponse, ctx: RequestContext): Promise<void> {
  if (!canEdit(ctx.user, accountIdForRequest(ctx))) {
    fail(res, 'forbidden', 'View only. Sign in as the owner to make changes.', 403)
    return
  }
  if (getEnv().FEATURE_ADD === 'false') {
    fail(res, 'feature_disabled', 'Adding titles is turned off', 404)
    return
  }
  const body = record(req.body)
  const action = body?.action
  if (action === 'draft') {
    const input = readDraftInput(req.body)
    if (input === null) {
      fail(res, 'bad_request', 'Invalid draft request', 400)
      return
    }
    ok(res, await aiDraft(createSheetsClient(getEnv()), input))
    return
  }
  if (action === 'create') {
    const input = readCreateInput(req.body)
    if (input === null) {
      fail(res, 'bad_request', 'Invalid item', 400)
      return
    }
    const result = await createItem(createSheetsClient(getEnv()), input)
    if (result.outcome === 'conflict') {
      fail(res, 'conflict', 'Already in this list', 409)
      return
    }
    if (result.outcome === 'invalid') {
      fail(res, 'bad_request', 'Invalid item', 400)
      return
    }
    ok(res, { item: result.item }, 201)
    return
  }
  fail(res, 'bad_request', 'Invalid request', 400)
}

async function lists(req: VercelRequest, res: VercelResponse, ctx: RequestContext): Promise<void> {
  if (req.method === 'POST') {
    await postList(req, res, ctx)
    return
  }
  if (!methodGuard(req, res, ['GET'])) return
  const refresh = req.query.refresh === '1' && canEdit(ctx.user, accountIdForRequest(ctx))
  const env = getEnv()
  const skipPicks = skippedPicks((await loadSettings()).picks, env.FEATURE_PICKS !== 'true')
  const data = await getCachedLists(() => readAll(createSheetsClient(env), { skipPicks }), { ttlMs: 15_000, force: refresh })
  ok(res, canEdit(ctx.user, accountIdForRequest(ctx)) ? data : stripPicks(data))
}

function stripPicks(data: ListsPayload): ListsPayload {
  const picks = Object.fromEntries(PICKS_IDS.map((id) => [id, []])) as unknown as ListsPayload['picks']
  const columns = { ...data.columns }
  for (const id of PICKS_IDS) delete columns[id]
  const warnings = data.warnings.filter((warning) => !(PICKS_IDS as readonly string[]).includes(warning.tab))
  return { ...data, picks, columns, warnings }
}

export default withAuth(lists)
