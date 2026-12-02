import { describe, expect, it } from 'vitest'
import { createSheetsClient } from '../client.js'
import { mapMainTab, mapPicksTab } from '../mapping.js'
import type { Env } from '../../config/env.js'

describe('mapMainTab', () => {
  const header = ['Genre', 'Title', 'Year', 'Status', 'Updated at', 'Director', 'My Rating', 'IMDb Rating', 'Notes', 'Franchise', 'Box office']

  it('parses rows, skips blanks, and suffixes duplicate titles', () => {
    const result = mapMainTab('movies', [
      header,
      ['Drama', 'Inception', 2010, 'Watched', 45000, 'Christopher Nolan', 9, 8.1, 'dreams', 'Nolan', ''],
      ['', '', '', '', '', '', '', '', '', '', ''],
      ['Sci-fi', 'Inception', 2010, 'Want to', '15/03/2023', 'Someone', 'N/A', '', '', '', ''],
    ])
    expect(result.items).toHaveLength(2)
    expect(result.items[0]?.id).toBe('movies:inception:2010')
    expect(result.items[1]?.id).toBe('movies:inception:2010~2')
    expect(result.items[0]?.updatedAt).toBe('2023-03-15T00:00:00.000Z')
    expect(result.items[1]?.updatedAt).toBe('2023-03-15T00:00:00.000Z')
    expect(result.items[0]?.myRating).toBe(9)
    expect(result.items[0]?.imdbRating).toBe(8.1)
    expect(result.items[1]?.myRating).toBeNull()
    expect(result.items[0]?.why).toBe('')
    expect(result.items[0]?.notes).toBe('dreams')
    expect(result.items[0]?.favourite).toBe(false)
    expect(result.items[0]?.creator).toBe('Christopher Nolan')
    expect(result.items[0]?.extra['box office']).toBe('')
    expect(result.items[0]?.dateAdded).toBeNull()
    expect(result.warnings.some((warning) => warning.code === 'duplicate_title')).toBe(true)
  })

  it('returns null ratings and no crash when rating columns are absent', () => {
    const result = mapMainTab('movies', [
      ['Title', 'Status'],
      ['Heat', 'Watched'],
    ])
    expect(result.columns.imdbRating).toBe(false)
    expect(result.items[0]?.myRating).toBeNull()
    expect(result.items[0]?.imdbRating).toBeNull()
  })

  it('maps Date added and keeps it out of extra', () => {
    const result = mapMainTab('movies', [
      ['Title', 'Date added', 'Date finished'],
      ['Heat', 45000, '2020-01-02'],
      ['Dune', '2026-11-17 23:39', ''],
      ['Blank', '', ''],
    ])
    expect(result.items[0]?.dateAdded).toBe('2023-03-15T00:00:00.000Z')
    expect(result.items[1]?.dateAdded).toBe('2026-11-17T18:09:00.000Z')
    expect(result.items[2]?.dateAdded).toBeNull()
    expect(result.items[0]?.extra['date added']).toBeUndefined()
    expect(result.items[0]?.extra['date finished']).toBe('2020-01-02')
  })

  it('maps the legacy why header and keeps date finished as an extra', () => {
    const result = mapMainTab('movies', [
      ['Title', "Notes / Why it's on the list", 'Date finished', 'IMDb Rating'],
      ['Heat', 'a heist', '2020-01-02', ''],
    ])
    expect(result.items[0]?.why).toBe('a heist')
    expect(result.items[0]?.notes).toBe('')
    expect(result.items[0]?.extra['date finished']).toBe('2020-01-02')
    expect(result.items[0]?.updatedAt).toBeNull()
  })

  it('turns a Sheets serial in a date column into a calendar date and leaves other numbers alone', () => {
    const result = mapMainTab('books', [
      ['Title', 'Date finished', 'Box office'],
      ['Atomic Habits', 46138, 46138],
      ['Dune', '', ''],
    ])
    expect(result.items[0]?.extra['date finished']).toBe('2026-04-26')
    expect(result.items[0]?.extra['box office']).toBe('46138')
    expect(result.items[1]?.extra['date finished']).toBe('')
  })

  it('splits comma-separated genres and keeps Description apart from Notes', () => {
    const result = mapMainTab('series', [
      ['Title', 'Why', 'Description', 'Genre', 'Notes'],
      ['Arcane', 'old blurb', 'A city split in two', 'Fantasy, Action, Drama', 'Season 2'],
    ])
    expect(result.items[0]?.why).toBe('A city split in two')
    expect(result.items[0]?.notes).toBe('Season 2')
    expect(result.items[0]?.genres).toEqual(['Fantasy', 'Action', 'Drama'])
    expect(result.items[0]?.extra.why).toBe('old blurb')
  })

  it('reads Favourite as Yes and leaves a blank cell off', () => {
    const result = mapMainTab('movies', [
      ['Title', 'Favourite'],
      ['Heat', 'Yes'],
      ['Dune', ''],
      ['Alien', 'yes'],
    ])
    expect(result.items.map((item) => item.favourite)).toEqual([true, false, true])
  })

  it('leaves description, notes, and genres empty when those columns are missing', () => {
    const result = mapMainTab('movies', [['Title'], ['Heat']])
    expect(result.items[0]?.why).toBe('')
    expect(result.items[0]?.notes).toBe('')
    expect(result.items[0]?.favourite).toBe(false)
    expect(result.items[0]?.genres).toEqual([])
  })

  it('maps a picks Description column and ignores a missing Notes column', () => {
    const result = mapPicksTab('movies-picks', [
      ['Title', 'Description', 'Genre'],
      ['Dune', 'A desert epic', 'Sci-fi, Adventure'],
    ])
    expect(result.items[0]?.why).toBe('A desert epic')
    expect(result.items[0]?.genres).toEqual(['Sci-fi', 'Adventure'])
  })

  it('warns and returns nothing when Title is missing', () => {
    const result = mapMainTab('movies', [['Status'], ['Watched']])
    expect(result.items).toEqual([])
    expect(result.warnings[0]?.code).toBe('missing_title_column')
  })

  it('keeps picks poster-only columns', () => {
    const result = mapPicksTab('movies-picks', [
      ['Title', 'Because you liked', 'Status'],
      ['Dune', 'Arrival', ''],
    ])
    expect(result.columns).toEqual({ poster: false, creator: false, franchise: false, imdbRating: false })
    expect(result.items[0]?.becauseYouLiked).toBe('Arrival')
    expect(result.items[0]?.targetList).toBe('movies')
  })
})

describe('SheetsClient surface', () => {
  it('exposes the value methods', () => {
    const client = createSheetsClient({ GOOGLE_SERVICE_ACCOUNT_EMAIL: 'bot@example.com', GOOGLE_PRIVATE_KEY: 'key', GOOGLE_SHEET_ID: 'sheet' } as Env)
    expect(Object.keys(client).sort()).toEqual(['appendValues', 'batchGetValues', 'batchUpdateValues', 'deleteRow'])
  })
})
