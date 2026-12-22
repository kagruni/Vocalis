import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { LanguageModel, Transcription } from '@undertone/core/providers'
import type { HistoryEntry } from '@undertone/core/types'
import { DictationController, MAX_RECORDING_MS, type AudioArchive, type CapturedAudio, type DictationState, type Recorder } from '../src/lib/dictation'
import type { Providers } from '../src/lib/providers'
import { applySettingsPatch, defaultMobileSettings, type MobileSettings } from '../src/lib/settings'

/** A second of a 440 Hz tone: loud enough to count as speech. */
function tone(ms = 1000): Int16Array {
  const pcm = new Int16Array((16_000 * ms) / 1000)
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16_000) * 8000)
  return pcm
}

class FakeRecorder implements Recorder {
  audio: CapturedAudio = { pcm: tone(), durationMs: 1000, interruption: null }
  levelListeners = new Set<(level: number, ms: number) => void>()
  interruptListeners = new Set<(reason: string) => void>()
  started = 0
  cancelled = 0
  failStart: Error | null = null
  /** When set, start or stop waits for this before finishing, like a slow native call. */
  startGate: Promise<void> | null = null
  stopGate: Promise<void> | null = null
  stopped = 0
  async start() {
    if (this.startGate) await this.startGate
    if (this.failStart) throw this.failStart
    this.started++
  }
  async stop() {
    if (this.stopGate) await this.stopGate
    this.stopped++
    return this.audio
  }
  async cancel() {
    this.cancelled++
  }
  onLevel(listener: (level: number, ms: number) => void) {
    this.levelListeners.add(listener)
    return () => this.levelListeners.delete(listener)
  }
  onInterrupted(listener: (reason: string) => void) {
    this.interruptListeners.add(listener)
    return () => this.interruptListeners.delete(listener)
  }
}

function gate(): { promise: Promise<void>; open(): void } {
  let open = () => {}
  const promise = new Promise<void>((resolve) => (open = resolve))
  return { promise, open }
}

class MemoryArchive implements AudioArchive {
  files = new Map<string, Int16Array>()
  save = async (id: string, pcm: Int16Array) => void this.files.set(id, pcm)
  load = async (id: string) => this.files.get(id) ?? null
  remove = async (id: string) => void this.files.delete(id)
}

function setup(options: {
  settings?: Parameters<typeof applySettingsPatch>[1]
  transcribe?: () => Promise<Transcription>
  model?: LanguageModel | null
} = {}) {
  const recorder = new FakeRecorder()
  const archive = new MemoryArchive()
  const history = new Map<string, HistoryEntry>()
  const copied: string[] = []
  const feedback: string[] = []
  const rules: unknown[] = []
  let settings: MobileSettings = applySettingsPatch(defaultMobileSettings(), options.settings ?? {})
  const transcribe = vi.fn<Providers['transcribe']>(options.transcribe ?? (async () => ({ text: ' um send it to under tone ', language: 'en' })))
  const providers: Providers = {
    transcribe,
    languageModel: () => (options.model === undefined ? null : options.model),
    test: vi.fn(),
    testTranscription: vi.fn(),
    testCleanup: vi.fn(),
  }
  const controller = new DictationController({
    recorder,
    archive,
    store: {
      addHistory: async (entry, id = randomUUID()) => {
        const saved = { id, ...entry }
        history.set(id, saved)
        return saved
      },
      updateHistory: async (id, patch) => {
        history.set(id, { ...history.get(id)!, ...patch })
      },
      listDictionary: async () => [{ id: 'd', phrase: 'under tone', replaceWith: 'Undertone', createdAt: 0 }],
      listSnippets: async () => [],
    },
    settings: () => settings,
    providers: () => providers,
    copy: async (text) => void copied.push(text),
    feedback: (kind) => void feedback.push(kind),
    saveRule: (rule) => void rules.push(rule),
    newId: randomUUID,
    now: () => 1_000,
  })
  const states: DictationState[] = []
  controller.subscribe((state) => states.push(state))
  return {
    controller,
    recorder,
    archive,
    history,
    copied,
    feedback,
    rules,
    states,
    transcribe,
    setSettings: (patch: Parameters<typeof applySettingsPatch>[1]) => (settings = applySettingsPatch(settings, patch)),
  }
}

describe('DictationController', () => {
  it('records, transcribes, cleans up, copies and saves', async () => {
    const { controller, copied, history, feedback, transcribe, states } = setup({ settings: { userName: 'Siobhán' } })
    await controller.start()
    expect(controller.getState().phase).toBe('listening')
    await controller.stop()

    expect(copied).toEqual(['Um send it to Undertone'])
    expect(transcribe.mock.calls[0]?.[0].vocabulary).toEqual(['Undertone', 'Siobhán'])
    const state = controller.getState()
    expect(state.phase).toBe('done')
    expect(state.result).toMatchObject({ text: 'Um send it to Undertone', wordCount: 5 })
    const saved = [...history.values()]
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ status: 'copied', rawText: 'um send it to under tone', durationMs: 1000, wordCount: 5, createdAt: 1_000 })
    expect(state.result?.historyId).toBe(saved[0]?.id)
    expect(feedback).toEqual(['start', 'stop', 'success'])
    expect(states.map((item) => item.phase)).toEqual(['starting', 'listening', 'processing', 'done'])
  })

  it('uses the cleanup model with the style picked for in-app dictation', async () => {
    const complete = vi.fn(async () => 'Send it to Undertone.')
    const { controller, copied } = setup({
      settings: { appDictationCategory: 'email', styles: { email: 'veryCasual' } },
      model: { label: 'm', complete, chat: vi.fn() },
    })
    await controller.start()
    await controller.stop()
    expect(copied).toEqual(['Send it to Undertone.'])
    expect((complete.mock.calls[0] as unknown[])[0]).toMatchObject({ user: expect.stringContaining('Very casual') })
  })

  it('says so when nothing was heard, without calling the provider', async () => {
    const { controller, recorder, transcribe, history } = setup()
    recorder.audio = { pcm: new Int16Array(16_000), durationMs: 1000, interruption: null }
    await controller.start()
    await controller.stop()
    expect(transcribe).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({ phase: 'idle', notice: expect.stringMatching(/Nothing was heard/) })
    expect(history.size).toBe(0)
  })

  it('keeps a failed dictation in History with its audio, and a retry replaces it', async () => {
    let fail = true
    const { controller, archive, history, copied } = setup({
      transcribe: async () => {
        if (fail) throw new Error('The transcription service is having trouble (503)')
        return { text: 'second time lucky', language: 'en' }
      },
    })
    await controller.start()
    await controller.stop()
    expect(controller.getState()).toMatchObject({ phase: 'error', error: { canRetry: true, message: expect.stringMatching(/503/) } })
    const [failed] = [...history.values()]
    expect(failed).toMatchObject({ status: 'error', warning: expect.stringMatching(/503/) })
    expect(archive.files.has(failed!.id)).toBe(true)

    fail = false
    await controller.retryHistory(failed!)
    expect(controller.getState().phase).toBe('done')
    expect(history.get(failed!.id)).toMatchObject({ status: 'copied', text: 'Second time lucky' })
    expect(history.size).toBe(1)
    expect(archive.files.size).toBe(0)
    expect(copied).toEqual(['Second time lucky'])
  })

  it('can retry the last failure even with History off, and then keeps only counts', async () => {
    let fail = true
    const { controller, history, archive } = setup({
      settings: { history: { enabled: false } },
      transcribe: async () => {
        if (fail) throw new Error('offline')
        return { text: 'three little words', language: null }
      },
    })
    await controller.start()
    await controller.stop()
    expect(history.size).toBe(0)
    expect(archive.files.size).toBe(0)
    fail = false
    await controller.retryLast()
    const saved = [...history.values()]
    expect(saved).toEqual([expect.objectContaining({ text: '', rawText: '', wordCount: 3, status: 'copied' })])
    expect(controller.getState().result?.historyId).toBeNull()
  })

  it('abandons processing on cancel without saving anything', async () => {
    let release: (value: Transcription) => void = () => {}
    const { controller, history, copied } = setup({ transcribe: () => new Promise((resolve) => (release = resolve)) })
    await controller.start()
    const stopping = controller.stop()
    await vi.waitFor(() => expect(controller.getState().phase).toBe('processing'))
    await controller.cancel()
    release({ text: 'too late', language: null })
    await stopping
    expect(controller.getState().phase).toBe('idle')
    expect(copied).toEqual([])
    expect(history.size).toBe(0)
  })

  it('cancels a recording and tells the recorder to throw it away', async () => {
    const { controller, recorder } = setup()
    await controller.start()
    await controller.cancel()
    expect(recorder.cancelled).toBe(1)
    expect(controller.getState().phase).toBe('idle')
  })

  it('finishes on its own when the microphone is interrupted or the cap is reached', async () => {
    const interrupted = setup()
    interrupted.recorder.audio = { ...interrupted.recorder.audio, interruption: 'A call came in' }
    await interrupted.controller.start()
    for (const listener of interrupted.recorder.interruptListeners) listener('A call came in')
    await vi.waitFor(() => expect(interrupted.controller.getState().phase).toBe('done'))
    expect(interrupted.copied).toHaveLength(1)

    const capped = setup()
    await capped.controller.start()
    for (const listener of capped.recorder.levelListeners) listener(0.1, MAX_RECORDING_MS)
    await vi.waitFor(() => expect(capped.controller.getState().phase).toBe('done'))
  })

  it('reports a microphone that will not start', async () => {
    const { controller, recorder } = setup()
    recorder.failStart = new Error('The microphone could not be started: in use')
    await controller.start()
    expect(controller.getState()).toMatchObject({ phase: 'error', error: { canRetry: false, message: expect.stringMatching(/in use/) } })
    expect(recorder.levelListeners.size).toBe(0)
  })

  it('treats a recording with no recognised speech as a notice, not an error', async () => {
    const { controller, history } = setup({ transcribe: async () => ({ text: '   ', language: null }) })
    await controller.start()
    await controller.stop()
    expect(controller.getState()).toMatchObject({ phase: 'idle', notice: expect.stringMatching(/No speech/) })
    expect(history.size).toBe(0)
  })

  it('drops the recording when cancelled while the recorder is still stopping', async () => {
    const { controller, recorder, transcribe, copied, history, feedback } = setup()
    await controller.start()
    const slowStop = gate()
    recorder.stopGate = slowStop.promise
    const stopping = controller.stop()
    expect(controller.getState().phase).toBe('listening')
    const cancelling = controller.cancel()
    expect(controller.getState().phase).toBe('idle')
    slowStop.open()
    await Promise.all([stopping, cancelling])
    expect(controller.getState().phase).toBe('idle')
    expect(transcribe).not.toHaveBeenCalled()
    expect(copied).toEqual([])
    expect(history.size).toBe(0)
    expect(feedback).toEqual(['start', 'stop', 'cancel'])
  })

  it('closes the microphone when cancelled while it is still opening', async () => {
    const { controller, recorder, feedback } = setup()
    const slowStart = gate()
    recorder.startGate = slowStart.promise
    const starting = controller.start()
    expect(controller.getState().phase).toBe('starting')
    const cancelling = controller.cancel()
    expect(controller.getState().phase).toBe('idle')
    // Nothing is open yet, so there is nothing to close until the start finishes.
    await Promise.resolve()
    expect(recorder.cancelled).toBe(0)
    slowStart.open()
    await Promise.all([starting, cancelling])
    expect(recorder.started).toBe(1)
    expect(recorder.cancelled).toBe(1)
    expect(controller.getState().phase).toBe('idle')
    expect(recorder.levelListeners.size).toBe(0)
    expect(feedback).toEqual(['cancel'])
  })

  it('stays idle when a cancelled start then fails', async () => {
    const { controller, recorder } = setup()
    const slowStart = gate()
    recorder.startGate = slowStart.promise
    recorder.failStart = new Error('in use')
    const starting = controller.start()
    const cancelling = controller.cancel()
    slowStart.open()
    await Promise.all([starting, cancelling])
    expect(recorder.cancelled).toBe(1)
    expect(controller.getState()).toMatchObject({ phase: 'idle', error: null })
  })

  it('waits for a cancelled start to close the microphone before starting again', async () => {
    const { controller, recorder } = setup()
    const slowStart = gate()
    recorder.startGate = slowStart.promise
    const first = controller.start()
    const cancelling = controller.cancel()
    const second = controller.start()
    expect(controller.getState().phase).toBe('starting')
    recorder.startGate = null
    slowStart.open()
    await Promise.all([first, cancelling, second])
    expect(recorder.started).toBe(2)
    expect(recorder.cancelled).toBe(1)
    expect(controller.getState().phase).toBe('listening')
  })

  it('finishes a hold-to-talk released before the microphone had opened', async () => {
    const { controller, recorder, copied } = setup()
    const slowStart = gate()
    recorder.startGate = slowStart.promise
    const starting = controller.start()
    await controller.stop()
    expect(controller.getState().phase).toBe('starting')
    slowStart.open()
    await starting
    expect(recorder.stopped).toBe(1)
    expect(controller.getState().phase).toBe('done')
    expect(copied).toEqual(['Um send it to Undertone'])
  })

  it('does not carry a pending stop over a cancel into the next dictation', async () => {
    const { controller, recorder } = setup()
    const slowStart = gate()
    recorder.startGate = slowStart.promise
    const first = controller.start()
    await controller.stop()
    const cancelling = controller.cancel()
    slowStart.open()
    await Promise.all([first, cancelling])
    recorder.startGate = null
    await controller.start()
    expect(controller.getState().phase).toBe('listening')
    expect(recorder.stopped).toBe(0)
  })

  it('says why it stopped when the app stopped it', async () => {
    const { controller, states } = setup()
    await controller.start()
    await controller.stop('Stopped when Undertone went to the background')
    expect(states.find((state) => state.phase === 'processing')?.notice).toBe('Stopped when Undertone went to the background')
    expect(controller.getState().phase).toBe('done')
  })

  it('runs command mode on the given text and saves it as a command', async () => {
    const complete = vi.fn(async (_prompt: { user: string }) => 'A shorter version.')
    const model = { label: 'fake', complete, chat: vi.fn() } as unknown as LanguageModel
    const { controller, copied, history } = setup({ model, transcribe: async () => ({ text: 'make it shorter', language: 'en' }) })
    await controller.start({ command: { selection: 'A much, much longer version of the text.' } })
    await controller.stop()
    expect(copied).toEqual(['A shorter version.'])
    const prompt = complete.mock.calls[0]?.[0] as unknown as { user: string }
    expect(prompt.user).toContain('<selected_text>\nA much, much longer version of the text.')
    expect(prompt.user).toContain('<instruction>\nmake it shorter')
    expect([...history.values()][0]).toMatchObject({ mode: 'command', text: 'A shorter version.', rawText: 'make it shorter' })
  })

  it('saves a spoken rule instead of copying anything', async () => {
    const model = { label: 'fake', complete: async () => '{"rule": "Never use exclamation marks", "scope": {}}', chat: vi.fn() } as unknown as LanguageModel
    const { controller, copied, rules, history } = setup({ model, transcribe: async () => ({ text: 'from now on never use exclamation marks', language: 'en' }) })
    await controller.start({ command: { selection: '' } })
    await controller.stop()
    expect(copied).toEqual([])
    expect(rules).toEqual([expect.objectContaining({ text: 'Never use exclamation marks', scope: {}, message: 'Saved: never use exclamation marks' })])
    expect(controller.getState()).toMatchObject({ phase: 'idle', notice: 'Saved: never use exclamation marks' })
    expect(history.size).toBe(0)
  })

  it('needs a cleanup model for command mode, and keeps no History entry for a failed command', async () => {
    const { controller, history } = setup({ model: null })
    await controller.start({ command: { selection: 'text' } })
    await controller.stop()
    expect(controller.getState()).toMatchObject({ phase: 'error', error: { message: expect.stringContaining('Command mode needs a cleanup model'), canRetry: true } })
    expect(history.size).toBe(0)
  })

  it('translates one dictation when asked, whatever the setting', async () => {
    const complete = vi.fn(async (_prompt: { user: string }) => 'Schick es an Undertone.')
    const model = { label: 'fake', complete, chat: vi.fn() } as unknown as LanguageModel
    const { controller } = setup({ model })
    await controller.start({ translateTo: 'de' })
    await controller.stop()
    expect((complete.mock.calls[0]?.[0] as unknown as { user: string }).user).toContain('Output language: German')
  })
})
