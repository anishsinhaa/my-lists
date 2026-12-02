import { normalizeTitle } from '../../src/lib/normalize.js'
import { MAIN_TAB_IDS, TAB_NAME, type MainTabId } from '../../src/types/lists.js'
import { resetListsCache } from '../sheets/cache.js'
import type { SheetsClient } from '../sheets/client.js'
import { buildColumnMap, MAIN_ALIASES, type MainField } from '../sheets/headers.js'

export interface DeleteItemInput {
  tab: MainTabId
  titleKey: string
}

export type DeleteItemResult =
  | { outcome: 'deleted' }
  | { outcome: 'not_found' }
  | { outcome: 'conflict' }
  | { outcome: 'invalid' }

function cellText(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim()
}

export async function deleteListItem(client: SheetsClient, input: DeleteItemInput): Promise<DeleteItemResult> {
  if (!(MAIN_TAB_IDS as readonly string[]).includes(input.tab)) return { outcome: 'invalid' }
  const titleKey = input.titleKey.trim()
  if (titleKey.length === 0) return { outcome: 'invalid' }
  const [batch] = await client.batchGetValues([`'${TAB_NAME[input.tab]}'!A1:AZ3000`])
  const values = batch?.values ?? []
  const map = buildColumnMap<MainField>(values[0] ?? [], MAIN_ALIASES)
  const titleIndex = map.index.title
  if (titleIndex === undefined) return { outcome: 'invalid' }
  const matches: number[] = []
  for (let index = 1; index < values.length; index += 1) {
    const row = values[index] ?? []
    if (normalizeTitle(cellText(row[titleIndex])) === titleKey) matches.push(index)
  }
  if (matches.length === 0) return { outcome: 'not_found' }
  if (matches.length > 1) return { outcome: 'conflict' }
  const rowIndex = matches[0]
  if (rowIndex === undefined || rowIndex < 1) return { outcome: 'not_found' }
  await client.deleteRow(TAB_NAME[input.tab], rowIndex)
  resetListsCache()
  return { outcome: 'deleted' }
}
