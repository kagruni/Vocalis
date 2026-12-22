import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HistoryEntry } from '@undertone/core/types'
import { Database } from '../src/main/store/database'

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date(2026, 5, 15, 14, 0, 0).getTime()

const entry = (overrides: Partial<Omit<HistoryEntry, 'id'>> = {}): Omit<HistoryEntry, 'id'> => ({
  createdAt: NOW,
  mode: 'dictation',
  rawText: 'raw',
  text: 'Some text here',
  app: 'Notes',
  bundleId: 'com.apple.Notes',
  durationMs: 6000,
  wordCount: 3,
  language: 'en',
  status: 'pasted',
  warning: null,
  ...overrides,
})

describe('Database', () => {
  let db: Database
  beforeEach(() => {
    db = new Database(':memory:')
  })
  afterEach(() => {
    db.close()
  })

  it('stores history newest first and round-trips every field', () => {
    db.addHistory(entry({ createdAt: NOW - 1000, text: 'older' }))
    const saved = db.addHistory(entry({ text: 'newer', warning: 'careful', app: null, bundleId: null, language: null }))
    const rows = db.listHistory()
    expect(rows.map((row) => row.text)).toEqual(['newer', 'older'])
    expect(rows[0]).toEqual(saved)
    expect(db.latestHistory()?.id).toBe(saved.id)
  })

  it('searches text, transcript and app, treating wildcards literally', () => {
    db.addHistory(entry({ text: '100% done', rawText: 'a' }))
    db.addHistory(entry({ text: 'meeting notes', rawText: 'b', app: 'Slack' }))
    db.addHistory(entry({ text: 'other', rawText: 'the quick fox' }))
    expect(db.listHistory({ search: 'slack' }).map((row) => row.text)).toEqual(['meeting notes'])
    expect(db.listHistory({ search: 'quick' }).map((row) => row.text)).toEqual(['other'])
    expect(db.listHistory({ search: '100%' }).map((row) => row.text)).toEqual(['100% done'])
    expect(db.listHistory({ search: '%' })).toHaveLength(1)
  })

  it('pages, deletes and clears', () => {
    for (let i = 0; i < 5; i++) db.addHistory(entry({ createdAt: NOW + i, text: `t${i}` }))
    expect(db.listHistory({ limit: 2, offset: 1 }).map((row) => row.text)).toEqual(['t3', 't2'])
    const [first] = db.listHistory({ limit: 1 })
    db.deleteHistory(first!.id)
    expect(db.listHistory()).toHaveLength(4)
    db.clearHistory()
    expect(db.listHistory()).toEqual([])
  })

  it('prunes by retention', () => {
    db.addHistory(entry({ createdAt: NOW - 40 * DAY }))
    db.addHistory(entry({ createdAt: NOW - 2 * DAY }))
    expect(db.pruneHistory(null, NOW)).toBe(0)
    expect(db.pruneHistory(30, NOW)).toBe(1)
    expect(db.listHistory()).toHaveLength(1)
  })

  it('computes stats', () => {
    expect(db.stats(NOW)).toMatchObject({ totalWords: 0, totalDictations: 0, averageWpm: 0, streakDays: 0, topApps: [] })

    db.addHistory(entry({ wordCount: 150, durationMs: 60_000 }))
    db.addHistory(entry({ wordCount: 50, durationMs: 60_000, createdAt: NOW - DAY, app: 'Slack' }))
    db.addHistory(entry({ wordCount: 10, durationMs: 5_000, createdAt: NOW - 2 * DAY, mode: 'command' }))
    db.addHistory(entry({ wordCount: 5, durationMs: 5_000, createdAt: NOW - 5 * DAY }))

    const stats = db.stats(NOW)
    expect(stats.totalDictations).toBe(4)
    expect(stats.totalWords).toBe(215)
    expect(stats.wordsToday).toBe(150)
    // Command mode output is not speech, so it stays out of words-per-minute.
    expect(stats.averageWpm).toBe(Math.round(205 / (125_000 / 60_000)))
    expect(stats.streakDays).toBe(3)
    expect(stats.topApps).toEqual([
      { app: 'Notes', words: 165 },
      { app: 'Slack', words: 50 },
    ])
  })

  it('keeps a streak alive until the end of the next day', () => {
    db.addHistory(entry({ createdAt: NOW - DAY }))
    db.addHistory(entry({ createdAt: NOW - 2 * DAY }))
    expect(db.stats(NOW).streakDays).toBe(2)
    expect(db.stats(NOW + DAY).streakDays).toBe(0)
  })

  it('manages dictionary entries and rejects duplicates', () => {
    const word = db.saveDictionaryEntry({ phrase: '  Kubernetes ', replaceWith: null })
    const rule = db.saveDictionaryEntry({ phrase: 'cube control', replaceWith: ' kubectl ' })
    expect(word).toMatchObject({ phrase: 'Kubernetes', replaceWith: null })
    expect(rule.replaceWith).toBe('kubectl')
    expect(db.listDictionary().map((item) => item.phrase)).toEqual(['cube control', 'Kubernetes'])

    expect(() => db.saveDictionaryEntry({ phrase: 'KUBERNETES', replaceWith: null })).toThrow(/already in your dictionary/)
    expect(() => db.saveDictionaryEntry({ phrase: '  ', replaceWith: null })).toThrow()

    const edited = db.saveDictionaryEntry({ id: word.id, phrase: 'kubernetes', replaceWith: 'K8s' })
    expect(edited).toMatchObject({ id: word.id, phrase: 'kubernetes', replaceWith: 'K8s' })

    db.deleteDictionaryEntry(rule.id)
    expect(db.listDictionary()).toHaveLength(1)
  })

  it('manages snippets', () => {
    const snippet = db.saveSnippet({ trigger: 'my address', expansion: '1 Main St\nSpringfield' })
    expect(db.listSnippets()).toEqual([snippet])
    expect(() => db.saveSnippet({ trigger: 'My Address', expansion: 'x' })).toThrow(/already have a snippet/)
    expect(() => db.saveSnippet({ trigger: 'empty', expansion: '  ' })).toThrow()
    expect(db.saveSnippet({ id: snippet.id, trigger: 'home address', expansion: 'x' })).toMatchObject({
      id: snippet.id,
      trigger: 'home address',
    })
    db.deleteSnippet(snippet.id)
    expect(db.listSnippets()).toEqual([])
  })

  it('creates and updates notes, most recently edited first', async () => {
    const first = db.saveNote({ title: 'First', content: 'a' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const second = db.saveNote({ title: 'Second', content: 'b' })
    expect(db.listNotes().map((note) => note.title)).toEqual(['Second', 'First'])

    await new Promise((resolve) => setTimeout(resolve, 5))
    const updated = db.saveNote({ id: first.id, title: 'First!', content: 'aa' })
    expect(updated.createdAt).toBe(first.createdAt)
    expect(updated.updatedAt).toBeGreaterThan(first.updatedAt)
    expect(db.listNotes().map((note) => note.title)).toEqual(['First!', 'Second'])

    db.deleteNote(second.id)
    expect(db.listNotes()).toHaveLength(1)
  })

  it('persists to disk and reopens without re-running migrations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vocalis-db-'))
    try {
      const path = join(dir, 'nested', 'data.sqlite')
      const first = new Database(path)
      first.addHistory(entry({ text: 'kept' }))
      first.close()
      const second = new Database(path)
      expect(second.listHistory().map((row) => row.text)).toEqual(['kept'])
      second.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
