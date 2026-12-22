import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MIGRATIONS } from '@undertone/core/db'
import type { HistoryEntry } from '@undertone/core/types'
import { Repository } from '../src/lib/db/repository'
import { nodeDriver } from './nodeDriver'

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date(2026, 11, 1, 15, 0, 0).getTime()

let driver: ReturnType<typeof nodeDriver>
let repository: Repository

beforeEach(async () => {
  driver = nodeDriver()
  repository = await Repository.open(driver, { newId: randomUUID, now: () => NOW })
})
afterEach(() => driver.close())

const entry = (patch: Partial<Omit<HistoryEntry, 'id'>> = {}): Omit<HistoryEntry, 'id'> => ({
  createdAt: NOW,
  mode: 'dictation',
  rawText: 'raw',
  text: 'Hello there',
  app: null,
  bundleId: null,
  durationMs: 60_000,
  wordCount: 2,
  language: 'en',
  status: 'copied',
  warning: null,
  ...patch,
})

describe('repository', () => {
  it('creates the shared schema, including full-text search', async () => {
    expect(await repository.schemaVersion()).toBe(MIGRATIONS.length)
    const tables = await driver.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    expect(tables.map((table) => table.name)).toEqual(expect.arrayContaining(['history', 'dictionary', 'snippets', 'notes', 'meetings', 'meeting_search']))
    // Opening again is a no-op.
    await Repository.open(driver, { newId: randomUUID })
    expect(await repository.schemaVersion()).toBe(MIGRATIONS.length)
  })

  it('stores, searches, updates and deletes history', async () => {
    const saved = await repository.addHistory(entry({ text: 'Lunch on Thursday 50% off' }))
    await repository.addHistory(entry({ text: 'Something else', createdAt: NOW - 1000 }))
    expect((await repository.listHistory()).map((item) => item.id)[0]).toBe(saved.id)
    expect(await repository.listHistory({ search: '50%' })).toHaveLength(1)
    expect(await repository.listHistory({ search: '_' })).toHaveLength(0)

    await repository.updateHistory(saved.id, { rawText: 'r', text: 'Changed', wordCount: 1, language: null, status: 'copied', warning: 'w' })
    expect(await repository.getHistory(saved.id)).toMatchObject({ text: 'Changed', warning: 'w', wordCount: 1 })

    await repository.deleteHistory(saved.id)
    expect(await repository.getHistory(saved.id)).toBeNull()
  })

  it('works out stats the way desktop does, leaving failures out', async () => {
    await repository.addHistory(entry({ wordCount: 100, durationMs: 60_000 }))
    await repository.addHistory(entry({ wordCount: 50, durationMs: 30_000, createdAt: NOW - DAY }))
    await repository.addHistory(entry({ wordCount: 10, createdAt: NOW - 2 * DAY }))
    await repository.addHistory(entry({ wordCount: 0, status: 'error', createdAt: NOW - 4 * DAY }))
    const stats = await repository.stats()
    expect(stats).toMatchObject({ totalWords: 160, totalDictations: 3, wordsToday: 100, streakDays: 3 })
    expect(stats.averageWpm).toBe(Math.round(160 / 2.5))
  })

  it('keeps a streak alive until the end of the next day', async () => {
    await repository.addHistory(entry({ createdAt: NOW - DAY }))
    await repository.addHistory(entry({ createdAt: NOW - 2 * DAY }))
    expect((await repository.stats()).streakDays).toBe(2)
  })

  it('prunes by retention, and forgets text but keeps counts', async () => {
    await repository.addHistory(entry({ createdAt: NOW - 40 * DAY }))
    const recent = await repository.addHistory(entry({ createdAt: NOW - DAY, warning: 'w' }))
    const failed = await repository.addHistory(entry({ status: 'error', wordCount: 0, text: '', rawText: '' }))
    expect(await repository.failedHistoryIds()).toEqual([failed.id])
    expect(await repository.pruneHistory(null)).toBe(0)
    expect(await repository.pruneHistory(30)).toBe(1)

    await repository.forgetHistoryText()
    expect(await repository.getHistory(recent.id)).toMatchObject({ text: '', rawText: '', warning: null, wordCount: 2 })
    expect(await repository.getHistory(failed.id)).toBeNull()
    expect((await repository.stats()).totalWords).toBe(2)
  })

  it('keeps dictionary phrases unique regardless of case', async () => {
    const first = await repository.saveDictionaryEntry({ phrase: ' Undertone ', replaceWith: '' })
    expect(first).toMatchObject({ phrase: 'Undertone', replaceWith: null })
    await expect(repository.saveDictionaryEntry({ phrase: 'undertone', replaceWith: null })).rejects.toThrow(/already in your dictionary/)
    const edited = await repository.saveDictionaryEntry({ id: first.id, phrase: 'under tone', replaceWith: 'Undertone' })
    expect(edited).toMatchObject({ id: first.id, replaceWith: 'Undertone' })
    await expect(repository.saveDictionaryEntry({ phrase: ' ', replaceWith: null })).rejects.toThrow(/Enter a word/)
    await repository.deleteDictionaryEntry(first.id)
    expect(await repository.listDictionary()).toEqual([])
  })

  it('saves snippets and notes', async () => {
    await repository.saveSnippet({ trigger: 'my email', expansion: 'sam@example.com' })
    await expect(repository.saveSnippet({ trigger: 'My Email', expansion: 'x' })).rejects.toThrow(/already have a snippet/)
    await expect(repository.saveSnippet({ trigger: 'x', expansion: ' ' })).rejects.toThrow(/text to insert/)
    expect(await repository.listSnippets()).toHaveLength(1)

    const note = await repository.saveNote({ title: 'Groceries', content: 'eggs' })
    const updated = await repository.saveNote({ id: note.id, title: 'Groceries', content: 'eggs, milk' })
    expect(updated).toMatchObject({ id: note.id, content: 'eggs, milk', createdAt: NOW })
    expect(await repository.listNotes()).toHaveLength(1)
    await repository.deleteNote(note.id)
    expect(await repository.getNote(note.id)).toBeNull()
  })
})

describe('web preview schema', () => {
  it('is the shared schema with plain tables in place of full-text search', async () => {
    const { WEB_MIGRATIONS } = await import('../src/lib/db/webSchema')
    expect(WEB_MIGRATIONS).toHaveLength(MIGRATIONS.length)
    expect(WEB_MIGRATIONS.join('\n')).not.toMatch(/fts5/i)
    const web = nodeDriver()
    const opened = await Repository.open(web, { newId: randomUUID, migrations: WEB_MIGRATIONS })
    await opened.saveNote({ title: 'works', content: '' })
    expect(await web.all('SELECT * FROM meeting_search')).toEqual([])
    web.close()
  })
})
