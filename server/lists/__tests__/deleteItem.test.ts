import { describe, expect, it } from 'vitest'
import type { SheetsClient } from '../../sheets/client.js'
import { deleteListItem } from '../deleteItem.js'

function memory(rows: unknown[][]) {
  const data = rows.map((row) => [...row])
  const deleted: number[] = []
  const client: SheetsClient & { rows: unknown[][]; deleted: number[] } = {
    rows: data,
    deleted,
    async batchGetValues() {
      return [{ range: 'A1:AZ3000', values: data.map((row) => [...row]) }]
    },
    async batchUpdateValues() {
      throw new Error('delete must not edit cells')
    },
    async appendValues() {
      throw new Error('delete must not append')
    },
    async deleteRow(_tab, rowIndex) {
      deleted.push(rowIndex)
      data.splice(rowIndex, 1)
    },
  }
  return client
}

const header = ['Title', 'Status']

describe('deleteListItem', () => {
  it('deletes the matching data row and leaves the header', async () => {
    const sheet = memory([header, ['Arrival', 'Want to'], ['Heat', 'Watched']])
    const result = await deleteListItem(sheet, { tab: 'movies', titleKey: 'heat' })
    expect(result).toEqual({ outcome: 'deleted' })
    expect(sheet.deleted).toEqual([2])
    expect(sheet.rows).toEqual([header, ['Arrival', 'Want to']])
  })

  it('returns not found and deletes nothing when the title is absent', async () => {
    const sheet = memory([header, ['Arrival', 'Want to']])
    const result = await deleteListItem(sheet, { tab: 'movies', titleKey: 'heat' })
    expect(result.outcome).toBe('not_found')
    expect(sheet.deleted).toEqual([])
    expect(sheet.rows[0]).toEqual(header)
  })

  it('returns a conflict and deletes nothing when two rows match', async () => {
    const sheet = memory([header, ['Heat', 'Want to'], ['HEAT', 'Watched']])
    const result = await deleteListItem(sheet, { tab: 'movies', titleKey: 'heat' })
    expect(result.outcome).toBe('conflict')
    expect(sheet.deleted).toEqual([])
    expect(sheet.rows).toHaveLength(3)
  })
})
