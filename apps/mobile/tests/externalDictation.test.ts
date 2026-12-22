import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { LanguageModel, Transcription } from '@undertone/core/providers'
import type { HistoryEntry } from '@undertone/core/types'
import {
  parseRequest,
  processExternalDictation,
  type DeliveryResult,
  type ExternalDictationRequest,
} from '../src/lib/android/externalDictation'
import { categoryForApp, setAppCategory, stylesWithOverride } from '../src/lib/appStyles'
import type { AudioArchive } from '../src/lib/dictation'
import type { Providers } from '../src/lib/providers'
import { applySettingsPatch, defaultMobileSettings, type SettingsPatch } from '../src/lib/settings'

function tone(ms = 1000): Int16Array {
  const pcm = new Int16Array((16_000 * ms) / 1000)
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16_000) * 8000)
  return pcm
}

class MemoryArchive implements AudioArchive {
  files = new Map<string, Int16Array>()
  save = async (id: string, pcm: Int16Array) => void this.files.set(id, pcm)
  load = async (id: string) => this.files.get(id) ?? null
  remove = async (id: string) => void this.files.delete(id)
}

function request(patch: Partial<ExternalDictationRequest> = {}): ExternalDictationRequest {
  return {
    id: 'req-1',
    source: 'bubble',
    audioUri: 'file:///cache/undertone-bubble-1.pcm',
    sampleRate: 16_000,
    durationMs: 1000,
    interruption: null,
    packageName: 'com.whatsapp',
    appLabel: 'WhatsApp',
    textBeforeCursor: 'Hey Sam,',
    incognito: false,
    styleOverride: null,
    mode: 'dictation',
    selection: null,
    text: null,
    promptId: null,
    imageBase64: null,
    ...patch,
  }
}

function setup(options: {
  settings?: SettingsPatch
  pcm?: Int16Array
  transcribe?: Providers['transcribe']
  model?: LanguageModel | null
  delivery?: DeliveryResult
  signal?: AbortSignal
  timeoutMs?: number
} = {}) {
  const archive = new MemoryArchive()
  const history: HistoryEntry[] = []
  const delivered: { id: string; text: string }[] = []
  const failures: { id: string; message: string; notice: boolean }[] = []
  const discarded: string[] = []
  const rules: unknown[] = []
  const settings = applySettingsPatch(defaultMobileSettings(), options.settings ?? {})
  const transcribe = vi.fn<Providers['transcribe']>(options.transcribe ?? (async (): Promise<Transcription> => ({ text: ' see you at noon ', language: 'en' })))
  const prompts: { system: string; user: string }[] = []
  const providers: Providers = {
    transcribe,
    languageModel: () => (options.model === undefined ? null : options.model),
    test: vi.fn(),
    testTranscription: vi.fn(),
    testCleanup: vi.fn(),
  }
  const deps = {
    readAudio: async () => options.pcm ?? tone(),
    discardAudio: (uri: string) => void discarded.push(uri),
    settings: () => settings,
    providers: () => providers,
    store: {
      addHistory: async (entry: Omit<HistoryEntry, 'id'>, id = randomUUID()) => {
        const saved = { id, ...entry }
        history.push(saved)
        return saved
      },
      updateHistory: vi.fn(),
      listDictionary: async () => [],
      listSnippets: async () => [],
    },
    archive,
    deliver: async (id: string, text: string) => {
      delivered.push({ id, text })
      return options.delivery ?? 'pasted'
    },
    fail: async (id: string, message: string, notice: boolean) => void failures.push({ id, message, notice }),
    newId: () => 'failed-1',
    now: () => 5_000,
    saveRule: (rule: unknown) => void rules.push(rule),
    samples: async () => [{ scope: 'voice', text: 'yo. short. no fuss.' }],
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  }
  return { deps, history, delivered, failures, discarded, archive, transcribe, prompts, rules }
}

/** A model that records the prompt it was given and answers with [reply]. */
function model(reply: string, seen: { system: string; user: string }[] = []): LanguageModel {
  return {
    label: 'stand-in',
    complete: async (prompt: { system: string; user: string }) => {
      seen.push(prompt)
      return reply
    },
  } as LanguageModel
}

describe('bubble and keyboard dictations', () => {
  it('delivers the cleaned-up text and records it in History with the app', async () => {
    const env = setup()
    const outcome = await processExternalDictation(request(), env.deps)
    expect(outcome).toBe('delivered')
    expect(env.delivered).toEqual([{ id: 'req-1', text: 'See you at noon' }])
    expect(env.history).toHaveLength(1)
    expect(env.history[0]).toMatchObject({
      createdAt: 5_000,
      mode: 'dictation',
      rawText: 'see you at noon',
      text: 'See you at noon',
      app: 'WhatsApp',
      bundleId: 'com.whatsapp',
      status: 'pasted',
      wordCount: 4,
      language: 'en',
    })
    expect(env.discarded).toEqual(['file:///cache/undertone-bubble-1.pcm'])
  })

  it('records a clipboard delivery as copied', async () => {
    const env = setup({ delivery: 'copied' })
    await processExternalDictation(request(), env.deps)
    expect(env.history[0]?.status).toBe('copied')
  })

  it('picks the style from the package, passes the text before the cursor, and honours per-app choices', async () => {
    const seen: { system: string; user: string }[] = []
    const env = setup({ model: model('See you at noon.', seen), settings: { styles: { personal: 'veryCasual', work: 'formal', email: 'formal', other: 'formal' } } })
    await processExternalDictation(request(), env.deps)
    const prompt = JSON.stringify(seen[0])
    expect(prompt).toContain('Hey Sam,')
    expect(env.delivered[0]?.text).toBe('See you at noon.')

    // The same app moved to "work" by the user gets the work style instead.
    const work: { system: string; user: string }[] = []
    const moved = setup({
      model: model('See you at noon.', work),
      settings: {
        styles: { personal: 'veryCasual', work: 'formal', email: 'formal', other: 'formal' },
        appStyles: [{ packageName: 'com.whatsapp', label: 'WhatsApp', category: 'work' }],
      },
    })
    await processExternalDictation(request(), moved.deps)
    expect(JSON.stringify(work[0])).not.toEqual(prompt)
  })

  it('keeps only the word count when history is off', async () => {
    const env = setup({ settings: { history: { enabled: false } } })
    await processExternalDictation(request(), env.deps)
    expect(env.history[0]).toMatchObject({ rawText: '', text: '', app: null, bundleId: null, wordCount: 4 })
  })

  it('sends no context and keeps only the word count for an incognito field', async () => {
    const seen: { system: string; user: string }[] = []
    const env = setup({ model: model('See you at noon.', seen) })
    expect(await processExternalDictation(request({ incognito: true }), env.deps)).toBe('delivered')
    expect(JSON.stringify(seen[0])).not.toContain('Hey Sam,')
    expect(env.delivered[0]?.text).toBe('See you at noon.')
    expect(env.history[0]).toMatchObject({ rawText: '', text: '', app: null, bundleId: null, warning: null, wordCount: 4 })
  })

  it('keeps no audio or entry when an incognito dictation fails', async () => {
    const env = setup({ transcribe: async () => Promise.reject(new Error('401 bad key')) })
    expect(await processExternalDictation(request({ incognito: true }), env.deps)).toBe('failed')
    expect(env.failures[0]?.message).toContain('401')
    expect(env.history).toHaveLength(0)
    expect(env.archive.files.size).toBe(0)
  })

  it('reports silence and very short recordings as notices without calling the provider', async () => {
    const silent = setup({ pcm: new Int16Array(16_000) })
    expect(await processExternalDictation(request(), silent.deps)).toBe('notice')
    expect(silent.failures[0]).toMatchObject({ notice: true })
    expect(silent.transcribe).not.toHaveBeenCalled()

    const short = setup({ pcm: tone(100) })
    expect(await processExternalDictation(request({ durationMs: 100 }), short.deps)).toBe('notice')
    expect(short.failures[0]?.message).toContain('too short')
    expect(short.history).toHaveLength(0)
  })

  it('treats an empty transcript as a notice', async () => {
    const env = setup({ transcribe: async () => ({ text: '  ', language: null }) })
    expect(await processExternalDictation(request(), env.deps)).toBe('notice')
    expect(env.delivered).toHaveLength(0)
  })

  it('keeps a failed dictation in History with its audio for a retry', async () => {
    const env = setup({ transcribe: async () => Promise.reject(new Error('401 bad key')) })
    expect(await processExternalDictation(request(), env.deps)).toBe('failed')
    expect(env.failures[0]).toMatchObject({ id: 'req-1', notice: false })
    expect(env.failures[0]?.message).toContain('401')
    expect(env.history[0]).toMatchObject({ id: 'failed-1', status: 'error', app: 'WhatsApp', bundleId: 'com.whatsapp' })
    expect(env.archive.files.get('failed-1')?.length).toBe(16_000)
  })

  it('gives up after the processing time limit', async () => {
    const env = setup({
      timeoutMs: 20,
      transcribe: ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    })
    expect(await processExternalDictation(request(), env.deps)).toBe('failed')
    expect(env.failures[0]?.message).toContain('Retry it from History')
    expect(env.history[0]?.status).toBe('error')
  })

  it('stops quietly when the user cancels on the bubble', async () => {
    const cancel = new AbortController()
    const env = setup({
      signal: cancel.signal,
      transcribe: ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    })
    const running = processExternalDictation(request(), env.deps)
    setTimeout(() => cancel.abort(), 5)
    expect(await running).toBe('cancelled')
    expect(env.failures).toHaveLength(0)
    expect(env.history).toHaveLength(0)
  })

  it('saves nothing when the surface had already given up', async () => {
    const env = setup({ delivery: 'cancelled' })
    expect(await processExternalDictation(request(), env.deps)).toBe('cancelled')
    expect(env.history).toHaveLength(0)
  })

  it('applies the keyboard style chip to this dictation only', () => {
    const settings = defaultMobileSettings()
    expect(stylesWithOverride(settings, null)).toBe(settings.styles)
    expect(stylesWithOverride(settings, 'veryCasual')).toEqual({ personal: 'veryCasual', work: 'veryCasual', email: 'veryCasual', other: 'veryCasual' })
  })
})

describe('request parsing', () => {
  it('accepts what the native side sends and rejects anything without an id or audio', () => {
    expect(parseRequest({ id: 'a', audioUri: 'file:///x', source: 'keyboard', durationMs: 900, packageName: 'com.slack' })).toMatchObject({
      id: 'a',
      source: 'keyboard',
      durationMs: 900,
      sampleRate: 16_000,
      packageName: 'com.slack',
      appLabel: null,
      incognito: false,
    })
    expect(parseRequest({ id: 'a', audioUri: 'f', incognito: true })?.incognito).toBe(true)
    expect(parseRequest({ id: 'a', audioUri: 'f', incognito: 'yes' })?.incognito).toBe(false)
    expect(parseRequest({ audioUri: 'file:///x' })).toBeNull()
    expect(parseRequest(null)).toBeNull()
    expect(parseRequest({ id: 'a', audioUri: 'f', source: 'other' })?.source).toBe('bubble')
  })
})

describe('per-app styles', () => {
  it('uses the user choice first, then the package', () => {
    expect(categoryForApp('com.google.android.gm', 'Gmail', [])).toBe('email')
    expect(categoryForApp('com.example.notes', 'Notes', [])).toBe('other')
    expect(categoryForApp('com.example.notes', 'Notes', [{ packageName: 'com.example.notes', label: 'Notes', category: 'work' }])).toBe('work')
    expect(categoryForApp(null, null, [])).toBe('other')
  })

  it('stores only choices that differ from the automatic category', () => {
    let overrides = setAppCategory([], 'com.example.notes', 'Notes', 'work')
    expect(overrides).toEqual([{ packageName: 'com.example.notes', label: 'Notes', category: 'work' }])
    overrides = setAppCategory(overrides, 'com.whatsapp', 'WhatsApp', 'personal')
    expect(overrides).toHaveLength(1)
    overrides = setAppCategory(overrides, 'com.example.notes', 'Notes', 'other')
    expect(overrides).toEqual([])
  })
})

describe('command, polish and screen questions from the bubble and keyboard', () => {
  it('reads the new request fields, and accepts a polish without audio', () => {
    expect(parseRequest({ id: 'p', mode: 'polish', text: 'hello', promptId: 'concise' })).toMatchObject({ mode: 'polish', text: 'hello', promptId: 'concise', audioUri: '' })
    expect(parseRequest({ id: 'c', mode: 'command' })).toBeNull()
    expect(parseRequest({ id: 'x', audioUri: 'file:///a.pcm', mode: 'weird' })).toMatchObject({ mode: 'dictation', selection: null, imageBase64: null })
  })

  it('runs a spoken command on the selection and records a command', async () => {
    const seen: { system: string; user: string }[] = []
    const env = setup({ model: model('See you at 12.', seen), transcribe: async () => ({ text: 'use numbers', language: 'en' }) })
    expect(await processExternalDictation(request({ mode: 'command', selection: 'See you at twelve.' }), env.deps)).toBe('delivered')
    expect(env.delivered).toEqual([{ id: 'req-1', text: 'See you at 12.' }])
    expect(seen[0]?.user).toContain('<selected_text>\nSee you at twelve.')
    expect(env.history[0]).toMatchObject({ mode: 'command', text: 'See you at 12.', status: 'pasted', app: 'WhatsApp' })
  })

  it('saves a spoken rule and says so instead of typing', async () => {
    const env = setup({ model: model('{"rule": "No emoji", "scope": {}}'), transcribe: async () => ({ text: 'never use emoji from now on', language: 'en' }) })
    expect(await processExternalDictation(request({ mode: 'command' }), env.deps)).toBe('notice')
    expect(env.rules).toEqual([expect.objectContaining({ text: 'No emoji', message: 'Saved: no emoji' })])
    expect(env.failures).toEqual([{ id: 'req-1', message: 'Saved: no emoji', notice: true }])
    expect(env.delivered).toEqual([])
  })

  it('keeps no audio when a command fails, since History can only retry dictations', async () => {
    const env = setup({ model: null })
    expect(await processExternalDictation(request({ mode: 'command', selection: 'x' }), env.deps)).toBe('failed')
    expect(env.archive.files.size).toBe(0)
    expect(env.failures[0]?.message).toMatch(/Command mode needs a cleanup model/)
  })

  it('polishes the field with a saved prompt, using the voice samples for My voice', async () => {
    const seen: { system: string; user: string }[] = []
    const env = setup({ model: model('yo, see you at noon', seen) })
    expect(await processExternalDictation(request({ mode: 'polish', audioUri: '', text: 'I will see you at noon.', promptId: 'my-voice' }), env.deps)).toBe('delivered')
    expect(env.transcribe).not.toHaveBeenCalled()
    expect(seen[0]?.user).toContain('<example>\nyo. short. no fuss.')
    expect(env.history[0]).toMatchObject({ mode: 'polish', rawText: 'I will see you at noon.', text: 'yo, see you at noon', durationMs: 0 })

    const same = setup({ model: model('Fine as it is.') })
    expect(await processExternalDictation(request({ mode: 'polish', audioUri: '', text: 'Fine as it is.' }), same.deps)).toBe('notice')
    expect(same.failures).toEqual([{ id: 'req-1', message: 'Nothing to change.', notice: true }])
  })

  it('answers a question about the screenshot and records it as shown', async () => {
    const seen: { system: string; user: string; image?: unknown }[] = []
    const env = setup({ model: model('It is a flight booking.', seen), transcribe: async () => ({ text: 'what is this page', language: 'en' }), delivery: 'shown' })
    expect(await processExternalDictation(request({ mode: 'lens', imageBase64: '/9j/4AAQ' }), env.deps)).toBe('delivered')
    expect(seen[0]?.image).toEqual({ mediaType: 'image/jpeg', base64: '/9j/4AAQ' })
    expect(env.history[0]).toMatchObject({ mode: 'lens', status: 'shown', text: 'It is a flight booking.' })
  })
})
