import { describe, expect, it } from 'vitest'
import type { SheetsClient } from '../../sheets/client.js'
import { createItem } from '../createItem.js'

function memory(rows: unknown[][]) {
  const data = rows.map((row) => [...row])
  const appended: Array<{ range: string; values: (string | number)[][] }> = []
  const client: SheetsClient & { rows: unknown[][]; appended: typeof appended } = {
    rows: data,
    appended,
    async batchGetValues() {
      return [{ range: 'A1:AZ3000', values: data.map((row) => [...row]) }]
    },
    async batchUpdateValues() {
      throw new Error('create must not edit existing cells')
    },
    async deleteRow() {
      throw new Error('create must not delete rows')
    },
    async appendValues(range, values) {
      appended.push({ range, values })
      for (const row of values) data.push([...row])
    },
  }
  return client
}

const now = new Date('2026-03-12T04:30:00.000Z')
const books = ['Title', 'Author', 'Year', 'Status', 'Genre', 'Description', 'Notes', 'Updated at', 'Date added', 'Poster', 'Director/Creator', 'Franchise', 'My Rating', 'IMDb Rating']

describe('createItem', () => {
  it('appends a book on the author column and stamps dates without touching the header', async () => {
    const sheet = memory([books])
    const header = [...books]
    const result = await createItem(sheet, {
      tab: 'books',
      title: 'Dune',
      year: 1965,
      genre: 'Science fiction',
      status: 'Want to buy',
      description: 'A desert planet hides the spice that every power wants.',
      notes: 'Start here',
      creator: 'Frank Herbert',
      poster: 'https://img.example/dune.jpg',
      imdbRating: 8.2,
    }, now)
    expect(result.outcome).toBe('created')
    expect(sheet.rows[0]).toEqual(header)
    expect(sheet.appended[0]?.range).toBe("'Books'!A:AZ")
    expect(sheet.rows[1]).toEqual([
      'Dune',
      'Frank Herbert',
      1965,
      'Want to buy',
      'Science fiction',
      'A desert planet hides the spice that every power wants.',
      'Start here',
      '12/03/2026',
      '2026-03-12 10:00',
      'https://img.example/dune.jpg',
      '',
      '',
      '',
      8.2,
    ])
    if (result.outcome === 'created') expect(result.item.extra.author).toBe('Frank Herbert')
  })

  it('rejects a duplicate title', async () => {
    const sheet = memory([['Title', 'Status', 'Updated at', 'Date added'], ['Heat', 'Want to', '', '']])
    const blocked = await createItem(sheet, { tab: 'movies', title: 'HEAT', year: 1995, status: 'Want to', description: 'A heist.' }, now)
    expect(blocked.outcome).toBe('conflict')
    expect(sheet.appended).toEqual([])
    const again = await createItem(sheet, { tab: 'movies', title: 'Heat', year: 1995, status: 'Want to', description: 'A heist.' }, now)
    expect(again.outcome).toBe('conflict')
    expect(sheet.rows).toHaveLength(2)
    expect(sheet.rows[0]).toEqual(['Title', 'Status', 'Updated at', 'Date added'])
  })

  it('rejects an empty title, year, or about note', async () => {
    const sheet = memory([['Title', 'Status']])
    const missingYear = await createItem(sheet, { tab: 'movies', title: 'Heat', status: 'Want to', description: 'A heist.' }, now)
    const missingAbout = await createItem(sheet, { tab: 'movies', title: 'Heat', year: 1995, status: 'Want to', description: '   ' }, now)
    const missingTitle = await createItem(sheet, { tab: 'movies', title: '   ', year: 1995, status: 'Want to', description: 'A heist.' }, now)
    expect(missingYear.outcome).toBe('invalid')
    expect(missingAbout.outcome).toBe('invalid')
    expect(missingTitle.outcome).toBe('invalid')
    expect(sheet.appended).toEqual([])
  })

  it('rejects a status that list does not use', async () => {
    const sheet = memory([['Title', 'Status']])
    const result = await createItem(sheet, { tab: 'books', title: 'Dune', status: 'Watched', description: '' }, now)
    expect(result.outcome).toBe('invalid')
    expect(sheet.appended).toEqual([])
  })
})
