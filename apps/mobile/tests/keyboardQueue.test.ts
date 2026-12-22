import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Repository } from '../src/lib/db/repository'
import type { AudioArchive } from '../src/lib/dictation'
import { LEFTOVER_WARNING, ingestPending, parsePendingEntry, type QueueFolder } from '../src/lib/keyboard/pendingQueue'
import { nodeDriver } from './nodeDriver'

const FIXTURES = join(import.meta.dirname, 'fixtures/keyboard')
const success = readFileSync(join(FIXTURES, 'pending-success.json'), 'utf8')
const failure = readFileSync(join(FIXTURES, 'pending-failure.json'), 'utf8')
const SUCCESS_ID = '0F8D2C1E-1111-4A2B-9C3D-123456789ABC'
const FAILURE_ID = '6A1B2C3D-2222-4A2B-9C3D-123456789ABC'
const NOW = 1_764_700_000_000

/** The pending/ folder, in memory. */
function memoryFolder(files: Record<string, string | Uint8Array>, modifiedAt = NOW): QueueFolder & { files: Map<string, string | Uint8Array> } {
  const map = new Map(Object.entries(files))
  return {
    files: map,
    list: async () => [...map.keys()].map((name) => ({ name, modifiedAt })),
    readText: async (name) => {
      const value = map.get(name)
      return typeof value === 'string' ? value : null
    },
    readBytes: async (name) => {
      const value = map.get(name)
      return value instanceof Uint8Array ? value : null
    },
    remove: async (name) => {
      map.delete(name)
    },
  }
}

function memoryArchive(): AudioArchive & { saved: Map<string, Int16Array> } {
  const saved = new Map<string, Int16Array>()
  return {
    saved,
    save: async (id, pcm) => {
      saved.set(id, pcm)
    },
    load: async (id) => saved.get(id) ?? null,
    remove: async (id) => {
      saved.delete(id)
    },
  }
}

let driver: ReturnType<typeof nodeDriver>
let repository: Repository

beforeEach(async () => {
  driver = nodeDriver()
  repository = await Repository.open(driver, { newId: randomUUID, now: () => NOW })
})
afterEach(() => driver.close())

describe('pending entries', () => {
  it('reads what the keyboard writes', () => {
    expect(parsePendingEntry(success)).toEqual({
      version: 1,
      id: SUCCESS_ID,
      createdAt: 1_764_600_000_000,
      mode: 'dictation',
      rawText: 'um hello there',
      text: 'Hello there.',
      durationMs: 2400,
      wordCount: 2,
      language: 'en',
      status: 'pasted',
      warning: null,
      audioFile: null,
      engine: 'inKeyboard',
      category: 'personal',
      rule: null,
    })
    expect(parsePendingEntry(failure)).toMatchObject({ status: 'error', audioFile: `${FAILURE_ID}.pcm`, language: null })
  })

  it('rejects what it cannot trust', () => {
    const base = JSON.parse(success) as Record<string, unknown>
    const variant = (patch: Record<string, unknown>) => JSON.stringify({ ...base, ...patch })
    expect(parsePendingEntry('{nope')).toBeNull()
    expect(parsePendingEntry('[]')).toBeNull()
    expect(parsePendingEntry(variant({ id: '../../etc' }))).toBeNull()
    expect(parsePendingEntry(variant({ status: 'typed' }))).toBeNull()
    expect(parsePendingEntry(variant({ status: 'shown' }))).toMatchObject({ status: 'shown' })
    expect(parsePendingEntry(variant({ rule: { text: '' } }))).toMatchObject({ rule: null })
    expect(parsePendingEntry(variant({ rule: { text: 'x'.repeat(301) } }))).toMatchObject({ rule: null })
    expect(parsePendingEntry(variant({ rule: { text: ' No emoji ', scope: { category: 'work', bogus: 1 } } }))).toMatchObject({
      rule: { text: 'No emoji', scope: { category: 'work' } },
    })
    expect(parsePendingEntry(variant({ wordCount: 'two' }))).toBeNull()
    expect(parsePendingEntry(variant({ audioFile: 'other.pcm' }))).toBeNull()
    expect(parsePendingEntry(variant({ version: 0 }))).toBeNull()
    expect(parsePendingEntry(variant({ version: 2 }))).toBe('newer')
    expect(parsePendingEntry(variant({ mode: 'weird' }))).toMatchObject({ mode: 'dictation' })
  })
})

describe('ingesting the queue', () => {
  it('adds successes and failures to History and empties the queue', async () => {
    const pcm = new Uint8Array([1, 0, 2, 0, 3, 0])
    const folder = memoryFolder({
      [`${SUCCESS_ID}.json`]: success,
      [`${FAILURE_ID}.json`]: failure,
      [`${FAILURE_ID}.pcm`]: pcm,
    })
    const archive = memoryArchive()
    const result = await ingestPending({ folder, store: repository, archive, historyEnabled: true, now: NOW })

    expect(result).toEqual({ added: 2, updated: 0, recovered: 0, skipped: 0, rejected: 0, deferred: 0 })
    expect(folder.files.size).toBe(0)
    expect(await repository.getHistory(SUCCESS_ID)).toMatchObject({
      text: 'Hello there.',
      rawText: 'um hello there',
      status: 'pasted',
      wordCount: 2,
      durationMs: 2400,
      app: null,
    })
    expect(await repository.getHistory(FAILURE_ID)).toMatchObject({ status: 'error', warning: 'There was no internet connection' })
    // Retry from History finds the audio where the app's own failures keep theirs.
    expect([...(archive.saved.get(FAILURE_ID) ?? [])]).toEqual([1, 2, 3])
    expect(await repository.failedHistoryIds()).toEqual([FAILURE_ID])
    expect((await repository.stats()).totalWords).toBe(2)
  })

  it('saves a rule spoken in command mode once, even with history off', async () => {
    const command = JSON.stringify({ ...JSON.parse(success), mode: 'command', text: '', wordCount: 0, rule: { text: 'Never use exclamation marks', scope: { category: 'email' } } })
    const rules: unknown[] = []
    const folder = memoryFolder({ [`${SUCCESS_ID}.json`]: command })
    await ingestPending({ folder, store: repository, archive: memoryArchive(), historyEnabled: false, now: NOW, saveRule: (rule) => rules.push(rule) })
    expect(rules).toEqual([{ text: 'Never use exclamation marks', scope: { category: 'email' } }])
    expect(await repository.getHistory(SUCCESS_ID)).toMatchObject({ mode: 'command', text: '' })
    folder.files.set(`${SUCCESS_ID}.json`, command)
    await ingestPending({ folder, store: repository, archive: memoryArchive(), historyEnabled: false, now: NOW, saveRule: (rule) => rules.push(rule) })
    expect(rules).toHaveLength(1)
  })

  it('keeps no audio for a failed command, which History could only retry as a dictation', async () => {
    const failedCommand = JSON.stringify({ ...JSON.parse(failure), mode: 'command' })
    const folder = memoryFolder({ [`${FAILURE_ID}.json`]: failedCommand, [`${FAILURE_ID}.pcm`]: new Uint8Array([1, 0, 2, 0]) })
    const archive = memoryArchive()
    await ingestPending({ folder, store: repository, archive, historyEnabled: true, now: NOW })
    expect(archive.saved.size).toBe(0)
    expect(await repository.getHistory(FAILURE_ID)).toMatchObject({ mode: 'command', status: 'error', warning: expect.stringContaining('the audio was not kept') })
    expect(folder.files.size).toBe(0)
  })

  it('is safe to run twice, and after a crash between adding and deleting', async () => {
    const folder = memoryFolder({ [`${SUCCESS_ID}.json`]: success })
    await ingestPending({ folder, store: repository, archive: memoryArchive(), historyEnabled: true, now: NOW })
    folder.files.set(`${SUCCESS_ID}.json`, success)
    const again = await ingestPending({ folder, store: repository, archive: memoryArchive(), historyEnabled: true, now: NOW })
    expect(again).toEqual({ added: 0, updated: 0, recovered: 0, skipped: 1, rejected: 0, deferred: 0 })
    expect(folder.files.size).toBe(0)
    expect(await repository.listHistory()).toHaveLength(1)
  })

  it('keeps only word counts when history is off, and drops failures', async () => {
    const folder = memoryFolder({
      [`${SUCCESS_ID}.json`]: success,
      [`${FAILURE_ID}.json`]: failure,
      [`${FAILURE_ID}.pcm`]: new Uint8Array([1, 0]),
    })
    const archive = memoryArchive()
    const result = await ingestPending({ folder, store: repository, archive, historyEnabled: false, now: NOW })
    expect(result).toEqual({ added: 1, updated: 0, recovered: 0, skipped: 1, rejected: 0, deferred: 0 })
    expect(await repository.getHistory(SUCCESS_ID)).toMatchObject({ text: '', rawText: '', wordCount: 2, warning: null })
    expect(await repository.getHistory(FAILURE_ID)).toBeNull()
    expect(archive.saved.size).toBe(0)
    expect(folder.files.size).toBe(0)
  })

  it('notes a failure whose audio went missing', async () => {
    const folder = memoryFolder({ [`${FAILURE_ID}.json`]: failure })
    await ingestPending({ folder, store: repository, archive: memoryArchive(), historyEnabled: true, now: NOW })
    expect((await repository.getHistory(FAILURE_ID))?.warning).toBe('There was no internet connection (the audio was not kept)')
  })

  it('deletes unreadable files, leaves newer ones, and cleans up old orphaned audio', async () => {
    const newer = JSON.stringify({ ...JSON.parse(success), version: 99, id: 'NEWER-1' })
    const folder = memoryFolder({
      'broken.json': '{"version":1',
      'NEWER-1.json': newer,
      'NEWER-1.pcm': new Uint8Array([0, 0]),
      'ORPHAN-1.pcm': new Uint8Array([0, 0]),
      '.tmp-in-progress.json': '{',
    })
    // Young orphans are left alone: the keyboard may still be writing their entry.
    let result = await ingestPending({ folder, store: repository, archive: memoryArchive(), historyEnabled: true, now: NOW })
    expect(result).toEqual({ added: 0, updated: 0, recovered: 0, skipped: 0, rejected: 1, deferred: 1 })
    expect([...folder.files.keys()].sort()).toEqual(['.tmp-in-progress.json', 'NEWER-1.json', 'NEWER-1.pcm', 'ORPHAN-1.pcm'])

    result = await ingestPending({ folder, store: repository, archive: memoryArchive(), historyEnabled: true, now: NOW + 2 * 60 * 60_000 })
    expect([...folder.files.keys()].sort()).toEqual(['.tmp-in-progress.json', 'NEWER-1.json', 'NEWER-1.pcm'])
  })

  it('turns a failure queued for Retry into the success when the keyboard retries it', async () => {
    // The keyboard queues the failure while it still offers Retry; the app takes it in.
    const archive = memoryArchive()
    const folder = memoryFolder({ [`${FAILURE_ID}.json`]: failure, [`${FAILURE_ID}.pcm`]: new Uint8Array([1, 0, 2, 0]) })
    await ingestPending({ folder, store: repository, archive, historyEnabled: true, now: NOW })
    expect(await repository.getHistory(FAILURE_ID)).toMatchObject({ status: 'error' })
    expect(archive.saved.has(FAILURE_ID)).toBe(true)

    // Retry worked: the keyboard queues the success under the same id.
    const retried = JSON.stringify({ ...JSON.parse(success), id: FAILURE_ID })
    folder.files.set(`${FAILURE_ID}.json`, retried)
    const result = await ingestPending({ folder, store: repository, archive, historyEnabled: true, now: NOW })
    expect(result).toMatchObject({ added: 0, updated: 1, skipped: 0 })
    expect(await repository.getHistory(FAILURE_ID)).toMatchObject({ status: 'pasted', text: 'Hello there.', rawText: 'um hello there', wordCount: 2, warning: null })
    expect(archive.saved.has(FAILURE_ID)).toBe(false)
    expect(await repository.failedHistoryIds()).toEqual([])
    expect(folder.files.size).toBe(0)
  })

  it('adds recordings a closed keyboard left behind, once they are an hour old', async () => {
    const pending = memoryFolder({})
    const later = NOW + 2 * 60 * 60_000
    const twoSeconds = new Uint8Array(64_000).fill(1)
    const capture = memoryFolder({
      [`${FAILURE_ID}.pcm`]: twoSeconds,
      [`${FAILURE_ID}.2.upload`]: new Uint8Array([0]),
      'tiny.pcm': new Uint8Array([1, 0]),
      '.in-progress.tmp': new Uint8Array([0]),
    })
    const session = memoryFolder({ [`${SUCCESS_ID}.pcm`]: twoSeconds })
    const leftovers = [
      { folder: capture, engine: 'inKeyboard' },
      { folder: session, engine: 'session' },
    ]
    const archive = memoryArchive()

    // Too young: the keyboard may still be recording, or may queue it itself when it next appears.
    let result = await ingestPending({ folder: pending, store: repository, archive, historyEnabled: true, now: NOW, leftovers })
    expect(result.recovered).toBe(0)
    expect(capture.files.size).toBe(4)

    // Already in History (queued earlier): only the file goes.
    await repository.addHistory({ createdAt: 1, mode: 'dictation', rawText: '', text: '', app: null, bundleId: null, durationMs: 2000, wordCount: 0, language: null, status: 'error', warning: 'x' }, SUCCESS_ID)
    result = await ingestPending({ folder: pending, store: repository, archive, historyEnabled: true, now: later, leftovers })
    expect(result.recovered).toBe(1)
    expect(await repository.getHistory(FAILURE_ID)).toMatchObject({ status: 'error', warning: LEFTOVER_WARNING, durationMs: 2000, createdAt: NOW - 2000 })
    expect(archive.saved.get(FAILURE_ID)?.length).toBe(32_000)
    expect([...capture.files.keys()]).toEqual(['.in-progress.tmp'])
    expect(session.files.size).toBe(0)
    expect((await repository.listHistory()).length).toBe(2)
  })

  it('deletes leftover recordings when history is off', async () => {
    const capture = memoryFolder({ [`${FAILURE_ID}.pcm`]: new Uint8Array(64_000) })
    const result = await ingestPending({
      folder: memoryFolder({}),
      store: repository,
      archive: memoryArchive(),
      historyEnabled: false,
      now: NOW + 2 * 60 * 60_000,
      leftovers: [{ folder: capture, engine: 'inKeyboard' }],
    })
    expect(result.recovered).toBe(0)
    expect(capture.files.size).toBe(0)
    expect(await repository.getHistory(FAILURE_ID)).toBeNull()
  })
})
