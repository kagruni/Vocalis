import { describe, expect, it, vi } from 'vitest'
import { encodeWav, type RecordedAudio } from '@undertone/core/audio'
import { ProviderError } from '@undertone/core/providers'
import type { HistoryEntry } from '@undertone/core/types'
import type { PipelineResult } from '../src/main/dictation/controller'
import {
  ConnectivityWatch,
  MAX_AUTO_FAILURES,
  PENDING_RETENTION_MS,
  PendingRecordings,
  decodeWav,
  isRetryable,
  keptMessage,
  shortReason,
  type PendingDeps,
  type PendingFiles,
  type PendingStore,
} from '../src/main/dictation/pendingRecordings'
import { Database } from '../src/main/store/database'
import { PendingHistory } from '../src/main/store/pendingHistory'

const NOW = 1_700_000_000_000
const AUDIO: RecordedAudio = { pcm: new Int16Array([1, -2, 3, 32767, -32768]), durationMs: 1200, peakLevel: 0.3 }
const CONTEXT = { app: 'Mail', bundleId: 'com.apple.mail', textBeforeCursor: 'Dear' }
const DOWN = new ProviderError('Could not reach the transcription service at https://api.openai.com/v1')

class MemoryFiles implements PendingFiles {
  readonly files = new Map<string, Uint8Array>()
  write(path: string, bytes: Uint8Array): void {
    this.files.set(path, bytes)
  }
  read(path: string): Uint8Array | null {
    return this.files.get(path) ?? null
  }
  remove(path: string): void {
    this.files.delete(path)
  }
  list(): string[] {
    return [...this.files.keys()]
  }
}

function heard(text: string): PipelineResult {
  return { rawText: text, text, language: 'en', warning: null, transcribedBy: 'file' }
}

function setup(options: { redo?: PendingDeps['redo']; historyEnabled?: boolean } = {}) {
  const db = new Database(':memory:')
  const store: PendingStore = new PendingHistory(db)
  const files = new MemoryFiles()
  let id = 0
  let now = NOW
  const recovered: string[] = []
  const redo = vi.fn(options.redo ?? (async () => heard('Hello there.')))
  const pending = new PendingRecordings({
    store,
    files,
    redo,
    language: () => 'de',
    historyEnabled: () => options.historyEnabled ?? true,
    onChanged: () => {},
    onRecovered: (text) => recovered.push(text),
    newId: () => `rec-${++id}`,
    now: () => now,
  })
  return { db, store, files, pending, redo, recovered, advance: (ms: number) => (now += ms) }
}

function keepOne(env: ReturnType<typeof setup>, error: unknown = DOWN): HistoryEntry {
  expect(env.pending.keep({ audio: AUDIO, mode: 'dictation', context: CONTEXT, error })).not.toBeNull()
  return env.store.pending().at(-1)!
}

describe('isRetryable', () => {
  it('keeps provider, key and network failures', () => {
    expect(isRetryable(new ProviderError('Add a speech-to-text API key in Settings'))).toBe(true)
    expect(isRetryable(DOWN)).toBe(true)
    expect(isRetryable(new ProviderError('The transcription service rejected the API key', 401))).toBe(true)
    expect(isRetryable(new ProviderError('The transcription service is rate limiting requests', 429))).toBe(true)
    expect(isRetryable(new ProviderError('The transcription service is having trouble (503)', 503))).toBe(true)
    expect(isRetryable(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))).toBe(true)
    expect(isRetryable(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }))).toBe(true)
  })

  it('drops cancellations and requests turned down for their content', () => {
    expect(isRetryable(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(false)
    expect(isRetryable(new ProviderError('The transcription service returned an error (400)', 400))).toBe(false)
    expect(isRetryable(new ProviderError('The screen could not be captured. Allow Screen Recording.'))).toBe(false)
    expect(isRetryable(new Error('Microphone unavailable'))).toBe(false)
    expect(isRetryable('nope')).toBe(false)
  })
})

describe('pill message', () => {
  it('keeps the reason short', () => {
    expect(shortReason(DOWN)).toBe('could not reach the transcription service')
    expect(shortReason(new ProviderError('The cleanup model is having trouble (502): Bad gateway upstream.', 502))).toBe(
      'the cleanup model is having trouble (502)',
    )
    expect(keptMessage(DOWN)).toBe("Couldn't transcribe: could not reach the transcription service. Saved — retry from Home.")
  })
})

describe('decodeWav', () => {
  it('reads back what encodeWav wrote', () => {
    expect([...decodeWav(encodeWav(AUDIO.pcm))!]).toEqual([...AUDIO.pcm])
    expect(decodeWav(new Uint8Array(10))).toBeNull()
  })
})

describe('PendingRecordings', () => {
  it('keeps a retryable failure as a failed entry with its recording', () => {
    const env = setup()
    const entry = keepOne(env)
    expect(entry).toMatchObject({ status: 'failed', text: '', mode: 'dictation', app: 'Mail', language: 'de', warning: DOWN.message })
    expect(entry.audioPath).toBe('pending-dictations/rec-1.wav')
    expect(env.files.files.has('pending-dictations/rec-1.wav')).toBe(true)
  })

  it('keeps nothing for a failure no retry can fix', () => {
    const env = setup()
    expect(env.pending.keep({ audio: AUDIO, mode: 'dictation', context: CONTEXT, error: new Error('boom') })).toBeNull()
    expect(env.store.pending()).toHaveLength(0)
    expect(env.files.list()).toHaveLength(0)
  })

  it('writes a successful retry into the same entry, drops the audio and offers the text', async () => {
    const env = setup()
    const entry = keepOne(env)
    expect(await env.pending.retry(entry.id)).toEqual({ ok: true, text: 'Hello there.' })
    expect(env.redo).toHaveBeenCalledWith(expect.objectContaining({ mode: 'dictation', language: 'de', context: expect.objectContaining({ app: 'Mail' }) }))
    expect(env.store.get(entry.id)).toMatchObject({ status: 'retried', text: 'Hello there.', wordCount: 2 })
    expect(env.store.get(entry.id)?.audioPath).toBeUndefined()
    expect(env.files.list()).toHaveLength(0)
    expect(env.recovered).toEqual(['Hello there.'])
  })

  it('removes the entry after a retry when History is off', async () => {
    const env = setup({ historyEnabled: false })
    const entry = keepOne(env)
    await env.pending.retry(entry.id)
    expect(env.store.get(entry.id)).toBeNull()
    expect(env.recovered).toEqual(['Hello there.'])
  })

  it('keeps the recording and records the reason when a retry fails', async () => {
    const env = setup({ redo: async () => Promise.reject(new ProviderError('The transcription service rejected the API key', 401)) })
    const entry = keepOne(env)
    expect(await env.pending.retry(entry.id)).toEqual({ ok: false, message: 'The transcription service rejected the API key' })
    expect(env.store.get(entry.id)).toMatchObject({ status: 'failed', warning: 'The transcription service rejected the API key' })
    expect(env.files.list()).toHaveLength(1)
  })

  it('retries automatically oldest first, and stops after repeated automatic failures', async () => {
    let fail = true
    const order: string[] = []
    const env = setup({
      redo: async (input) => {
        order.push(input.context.app ?? '')
        if (fail) throw DOWN
        return heard('ok')
      },
    })
    env.pending.keep({ audio: AUDIO, mode: 'dictation', context: { ...CONTEXT, app: 'First' }, error: DOWN })
    env.advance(1000)
    env.pending.keep({ audio: AUDIO, mode: 'command', context: { ...CONTEXT, app: 'Second' }, error: DOWN })
    await env.pending.retryAll()
    expect(order).toEqual(['First', 'Second'])
    for (let i = 1; i < MAX_AUTO_FAILURES; i++) await env.pending.retryAll()
    expect(order).toHaveLength(2 * MAX_AUTO_FAILURES)
    await env.pending.retryAll()
    expect(order).toHaveLength(2 * MAX_AUTO_FAILURES)

    // A manual retry still works.
    fail = false
    const first = env.store.pending()[0]!
    expect(await env.pending.retry(first.id, 'manual')).toEqual({ ok: true, text: 'ok' })
  })

  it('sweeps expired recordings, entries without audio and audio without entries', () => {
    const env = setup()
    const old = keepOne(env)
    env.advance(PENDING_RETENTION_MS + 1)
    const fresh = keepOne(env)
    env.files.write('pending-dictations/orphan.wav', new Uint8Array(44))
    env.pending.sweep()
    expect(env.store.get(old.id)).toBeNull()
    expect(env.store.get(fresh.id)).not.toBeNull()
    expect(env.files.list()).toEqual([fresh.audioPath])

    env.files.remove(fresh.audioPath!)
    env.pending.sweep()
    expect(env.store.get(fresh.id)).toBeNull()
  })

  it('forgets every recording when History is cleared', () => {
    const env = setup()
    keepOne(env)
    keepOne(env)
    env.db.clearHistory()
    env.pending.forgetAll()
    expect(env.files.list()).toHaveLength(0)
  })

  it('leaves failed entries out of the stats and Paste last transcript', async () => {
    const env = setup()
    env.db.addHistory({
      createdAt: NOW - 1,
      mode: 'dictation',
      rawText: 'earlier',
      text: 'Earlier.',
      app: null,
      bundleId: null,
      durationMs: 1000,
      wordCount: 1,
      language: 'en',
      status: 'pasted',
      warning: null,
    })
    keepOne(env)
    expect(env.db.stats(NOW).totalDictations).toBe(1)
    expect(new PendingHistory(env.db).latestText()).toBe('Earlier.')
  })
})

describe('ConnectivityWatch', () => {
  it('fires when the network comes back while something is pending', () => {
    let online = false
    let active = true
    const onOnline = vi.fn()
    const watch = new ConnectivityWatch({ isOnline: () => online, active: () => active, onOnline })
    watch.poll()
    online = true
    watch.poll()
    expect(onOnline).toHaveBeenCalledTimes(1)
    watch.poll()
    expect(onOnline).toHaveBeenCalledTimes(1)

    active = false
    online = false
    watch.poll()
    online = true
    active = true
    watch.poll()
    expect(onOnline).toHaveBeenCalledTimes(1)
  })
})
