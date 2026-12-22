import { describe, expect, it } from 'vitest'
import { MIGRATIONS, toFtsQuery } from '../src/db'

describe('database schema', () => {
  it('is a list of SQL steps, the first creating the history table', () => {
    expect(MIGRATIONS.length).toBeGreaterThan(0)
    expect(MIGRATIONS[0]).toMatch(/CREATE TABLE history/)
  })

  it('turns free text into a prefix query that cannot inject syntax', () => {
    expect(toFtsQuery('  ship-date: Thursday!  ')).toBe('"ship"* "date"* "Thursday"*')
    expect(toFtsQuery('"); DROP')).toBe('"DROP"*')
    expect(toFtsQuery('')).toBe('')
  })
})
