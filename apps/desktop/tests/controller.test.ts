import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Answer, DictationState, HistoryEntry, PreferenceScope, ScreenImage, SoundCue } from '@undertone/core/types'
import type { RecordedAudio } from '@undertone/core/audio'
import {
  DictationController,
  TIMING,
  type LiveTranscription,
  type PipelineInput,
  type PipelineResult,
} from '../src/main/dictation/controller'
import { notPastedMessage } from '../src/main/output/paster'

const SPEECH: RecordedAudio = { pcm: new Int16Array(16_000), durationMs: 1000, peakLevel: 0.2 }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setup(overrides: { doubleTap?: boolean; streaming?: boolean } = {}) {
  const states: DictationState[] = []
  const sounds: SoundCue[] = []
  const history: Omit<HistoryEntry, 'id'>[] = []
  const rules: { text: string; scope: PreferenceScope }[] = []
  const calls = { start: 0, stop: 0, cancel: 0, pasteLast: 0, selection: 0, screen: 0 }
  const delivered: string[] = []
  const answers: Answer[] = []
  const processed: PipelineInput[] = []

  const world = {
    startGate: Promise.resolve() as Promise<void>,
    audio: SPEECH,
    result: { rawText: 'um hello', text: 'Hello. ', language: 'en', warning: null } as PipelineResult,
    processGate: null as Promise<PipelineResult> | null,
    delivery: 'pasted' as 'pasted' | 'failed',
    selection: 'selected text',
    screen: { mediaType: 'image/jpeg', base64: 'AAAA' } as ScreenImage | null,
    /** What the recorder was told to do with each chunk. */
    onChunk: null as ((pcm: Int16Array) => void) | null,
  }
  /** Each live transcription opened, with what happened to it. */
  const lives: { appended: number; cancelled: boolean; live: LiveTranscription }[] = []

  const controller = new DictationController({
    recorder: {
      start: (onChunk) => {
        calls.start++
        world.onChunk = onChunk ?? null
        return world.startGate
      },
      stop: async () => {
        calls.stop++
        return world.audio
      },
      cancel: () => {
        calls.cancel++
      },
    },
    captureContext: async () => ({ app: 'Notes', bundleId: 'com.apple.Notes', textBeforeCursor: null }),
    captureSelection: async () => {
      calls.selection++
      return world.selection
    },
    captureScreen: async () => {
      calls.screen++
      return world.screen
    },
    present: (answer) => answers.push(answer),
    process: (input) => {
      processed.push(input)
      return world.processGate ?? Promise.resolve(world.result)
    },
    ...(overrides.streaming
      ? {
          openLive: () => {
            const entry = {
              appended: 0,
              cancelled: false,
              live: {
                append: (pcm: Int16Array) => {
                  entry.appended += pcm.length
                },
                finish: async () => ({ text: 'streamed', language: null }),
                cancel: () => {
                  entry.cancelled = true
                },
              },
            }
            lives.push(entry)
            return entry.live
          },
        }
      : {}),
    deliver: async (text) => {
      delivered.push(text)
      return world.delivery
    },
    record: (entry) => history.push(entry),
    saveRule: (rule) => {
      rules.push(rule)
      return `Saved: ${rule.text}`
    },
    pasteLast: () => {
      calls.pasteLast++
    },
    play: (cue) => sounds.push(cue),
    onState: (state) => states.push(state),
    options: () => ({ doubleTapHandsFree: overrides.doubleTap ?? true, pasteLastLabel: '⌃⌘V' }),
  })

  const phases = () => states.map((state) => state.phase)
  return { controller, states, sounds, history, rules, calls, delivered, answers, processed, world, phases, lives }
}

/** A rejected promise that does not trip the unhandled-rejection check before the code under test awaits it. */
function rejected(message: string): Promise<never> {
  const promise = Promise.reject(new Error(message))
  promise.catch(() => {})
  return promise
}

/** Lets pending promise continuations run without advancing the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0)

describe('DictationController', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('records while the key is held and pastes on release', async () => {
    const t = setup()
    t.controller.handleActivate('pushToTalk')
    await settle()
    expect(t.controller.getState()).toMatchObject({ phase: 'listening', mode: 'dictation', locked: false })

    await vi.advanceTimersByTimeAsync(1500)
    t.controller.handleRelease('pushToTalk')
    await settle()

    expect(t.phases()).toEqual(['initializing', 'listening', 'processing', 'idle'])
    expect(t.delivered).toEqual(['Hello. '])
    expect(t.sounds).toEqual(['start', 'stop'])
    expect(t.history).toHaveLength(1)
    expect(t.history[0]).toMatchObject({
      mode: 'dictation',
      rawText: 'um hello',
      text: 'Hello.',
      app: 'Notes',
      wordCount: 1,
      durationMs: 1000,
      status: 'pasted',
    })
    expect(t.calls.selection).toBe(0)
  })

  it('treats a lone tap as a mistake once the double-tap window passes', async () => {
    const t = setup()
    t.controller.handleActivate('pushToTalk')
    await settle()
    await vi.advanceTimersByTimeAsync(100)
    t.controller.handleRelease('pushToTalk')
    expect(t.controller.getState().phase).toBe('listening')

    await vi.advanceTimersByTimeAsync(TIMING.doubleTapWindowMs)
    expect(t.controller.getState()).toMatchObject({ phase: 'idle' })
    expect(t.controller.getState().message).toMatch(/double-tap/i)
    expect(t.calls.cancel).toBe(1)
    expect(t.delivered).toEqual([])

    await vi.advanceTimersByTimeAsync(TIMING.messageMs)
    expect(t.controller.getState().message).toBeNull()
  })

  it('locks into hands-free on a double-tap and stops on the next press', async () => {
    const t = setup()
    t.controller.handleActivate('pushToTalk')
    await settle()
    await vi.advanceTimersByTimeAsync(100)
    t.controller.handleRelease('pushToTalk')
    await vi.advanceTimersByTimeAsync(150)
    t.controller.handleActivate('pushToTalk')
    expect(t.controller.getState()).toMatchObject({ phase: 'listening', locked: true })

    t.controller.handleRelease('pushToTalk')
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.controller.getState().phase).toBe('listening')

    t.controller.handleActivate('pushToTalk')
    await settle()
    expect(t.controller.getState().phase).toBe('idle')
    expect(t.delivered).toEqual(['Hello. '])
  })

  it('cancels a tap immediately when double-tap is switched off', async () => {
    const t = setup({ doubleTap: false })
    t.controller.handleActivate('pushToTalk')
    await settle()
    await vi.advanceTimersByTimeAsync(100)
    t.controller.handleRelease('pushToTalk')
    expect(t.controller.getState().phase).toBe('idle')
    expect(t.calls.cancel).toBe(1)
  })

  it('locks when the hands-free chord is pressed during a hold', async () => {
    const t = setup()
    t.controller.handleActivate('pushToTalk')
    await settle()
    t.controller.handleActivate('handsFree')
    t.controller.handleRelease('handsFree')
    t.controller.handleRelease('pushToTalk')
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.controller.getState()).toMatchObject({ phase: 'listening', locked: true })

    t.controller.handleActivate('handsFree')
    await settle()
    expect(t.delivered).toHaveLength(1)
  })

  it('starts and commits hands-free recording on successive shortcut presses', async () => {
    const t = setup()
    t.controller.handleActivate('handsFree')
    await settle()
    expect(t.controller.getState()).toMatchObject({ phase: 'listening', locked: true })

    t.controller.handleActivate('handsFree')
    await settle()
    expect(t.controller.getState().phase).toBe('idle')
    expect(t.delivered).toEqual(['Hello. '])
  })

  it('upgrades a hold to command mode and applies the instruction to the selection', async () => {
    const t = setup()
    t.world.result = { rawText: 'make this formal', text: 'Formal text', language: 'en', warning: null }
    t.controller.handleActivate('pushToTalk')
    await settle()
    t.controller.handleActivate('commandMode')
    expect(t.controller.getState().mode).toBe('command')

    await vi.advanceTimersByTimeAsync(1200)
    // Whichever key lifts first, only the command chord ends the recording.
    t.controller.handleRelease('pushToTalk')
    expect(t.controller.getState().phase).toBe('listening')
    t.controller.handleRelease('commandMode')
    await settle()

    expect(t.calls.selection).toBe(1)
    expect(t.processed[0]).toMatchObject({ mode: 'command', selection: 'selected text' })
    expect(t.history[0]).toMatchObject({ mode: 'command', text: 'Formal text' })
  })

  it('answers a question about the screen in a window instead of typing', async () => {
    const t = setup()
    t.world.result = { rawText: 'what does this error mean', text: 'The build cannot find the module.', language: 'en', warning: null }
    t.controller.handleActivate('lens')
    await settle()
    expect(t.controller.getState()).toMatchObject({ phase: 'listening', mode: 'lens' })
    expect(t.calls.screen).toBe(1)

    await vi.advanceTimersByTimeAsync(1500)
    t.controller.handleRelease('lens')
    await settle()

    expect(t.processed[0]).toMatchObject({ mode: 'lens', screen: { mediaType: 'image/jpeg', base64: 'AAAA' } })
    expect(t.answers).toEqual([{ question: 'what does this error mean', answer: 'The build cannot find the module.' }])
    expect(t.delivered).toEqual([])
    expect(t.history[0]).toMatchObject({ mode: 'lens', status: 'shown', text: 'The build cannot find the module.' })
  })

  it('captures the screen when a hold is upgraded to a screen question, and only then', async () => {
    const t = setup()
    t.controller.handleActivate('pushToTalk')
    await settle()
    expect(t.calls.screen).toBe(0)
    t.controller.handleActivate('lens')
    expect(t.calls.screen).toBe(1)
    expect(t.controller.getState().mode).toBe('lens')
  })

  it('backs off when another key shows the chord was part of a different shortcut', async () => {
    const t = setup()
    t.controller.handleActivate('pushToTalk')
    await settle()
    await vi.advanceTimersByTimeAsync(200)
    t.controller.handleForeignKey()
    expect(t.controller.getState().phase).toBe('idle')
    expect(t.calls.cancel).toBe(1)
  })

  it('ignores stray keys once the speaker is clearly dictating', async () => {
    const t = setup()
    t.controller.handleActivate('pushToTalk')
    await settle()
    await vi.advanceTimersByTimeAsync(TIMING.foreignKeyWindowMs + 1)
    t.controller.handleForeignKey()
    expect(t.controller.getState().phase).toBe('listening')
  })

  it('cancels on the cancel chord and discards an in-flight result', async () => {
    const t = setup()
    const gate = deferred<PipelineResult>()
    t.world.processGate = gate.promise
    t.controller.handleActivate('pushToTalk')
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    t.controller.handleRelease('pushToTalk')
    await settle()
    expect(t.controller.getState().phase).toBe('processing')

    t.controller.handleActivate('cancel')
    expect(t.processed[0]?.signal.aborted).toBe(true)
    gate.resolve(t.world.result)
    await settle()

    expect(t.controller.getState().phase).toBe('idle')
    expect(t.delivered).toEqual([])
    expect(t.history).toEqual([])
    expect(t.sounds.at(-1)).toBe('cancel')
  })

  it('skips transcription when nothing audible was recorded', async () => {
    const t = setup()
    t.world.audio = { pcm: new Int16Array(16_000), durationMs: 1000, peakLevel: 0.001 }
    t.controller.handleActivate('pushToTalk')
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    t.controller.handleRelease('pushToTalk')
    await settle()
    expect(t.processed).toEqual([])
    expect(t.controller.getState()).toMatchObject({ phase: 'idle', message: 'No speech detected' })
  })

  it('waits for the microphone before honouring an early release', async () => {
    const t = setup()
    const gate = deferred<void>()
    t.world.startGate = gate.promise
    t.controller.handleActivate('pushToTalk')
    await vi.advanceTimersByTimeAsync(600)
    t.controller.handleRelease('pushToTalk')
    expect(t.controller.getState().phase).toBe('initializing')

    gate.resolve()
    await settle()
    expect(t.calls.stop).toBe(1)
    expect(t.controller.getState().phase).toBe('idle')
  })

  it('surfaces a microphone failure and recovers', async () => {
    const t = setup()
    t.world.startGate = rejected('Microphone access was denied')
    t.controller.handleActivate('pushToTalk')
    await settle()
    expect(t.controller.getState()).toMatchObject({ phase: 'error', message: 'Microphone access was denied' })
    expect(t.sounds).toEqual(['error'])

    await vi.advanceTimersByTimeAsync(TIMING.messageMs)
    expect(t.controller.getState()).toMatchObject({ phase: 'idle', message: null })

    t.world.startGate = Promise.resolve()
    t.controller.handleActivate('pushToTalk')
    await settle()
    expect(t.controller.getState().phase).toBe('listening')
  })

  it('reports a pipeline failure without delivering anything', async () => {
    const t = setup()
    t.world.processGate = rejected('The transcription service rejected the API key')
    t.controller.handleActivate('pushToTalk')
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    t.controller.handleRelease('pushToTalk')
    await settle()
    expect(t.controller.getState()).toMatchObject({
      phase: 'error',
      message: 'The transcription service rejected the API key',
    })
    expect(t.delivered).toEqual([])
  })

  it('points the user to Paste last transcript when keystrokes cannot be sent', async () => {
    const t = setup()
    t.world.delivery = 'failed'
    t.controller.handleActivate('pushToTalk')
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    t.controller.handleRelease('pushToTalk')
    await settle()
    expect(t.controller.getState().message).toBe(notPastedMessage('⌃⌘V'))
    expect(t.history[0]?.status).toBe('error')
  })

  it('stops a runaway recording at the time limit', async () => {
    const t = setup()
    t.controller.start('dictation')
    await settle()
    expect(t.controller.getState()).toMatchObject({ phase: 'listening', locked: true })
    await vi.advanceTimersByTimeAsync(TIMING.maxRecordingMs)
    expect(t.calls.stop).toBe(1)
    expect(t.delivered).toHaveLength(1)
  })

  it('runs a task with the same busy state, and refuses a second one meanwhile', async () => {
    const t = setup()
    const gate = deferred<string | null>()
    const running = t.controller.runTask('polish', () => gate.promise)
    expect(t.controller.getState()).toMatchObject({ phase: 'processing', mode: 'polish' })

    // Neither a dictation nor another task can start on top of it.
    t.controller.handleActivate('pushToTalk')
    let ranSecond = false
    await t.controller.runTask('polish', async () => {
      ranSecond = true
      return null
    })
    expect(ranSecond).toBe(false)
    expect(t.calls.start).toBe(0)

    gate.resolve('Polish applied')
    await running
    expect(t.controller.getState()).toMatchObject({ phase: 'idle', message: 'Polish applied' })
  })

  it('shows a task failure and lets the cancel chord abort a task', async () => {
    const failing = setup()
    await failing.controller.runTask('polish', async () => {
      throw new Error('Polish needs a cleanup model')
    })
    expect(failing.controller.getState()).toMatchObject({ phase: 'error', message: 'Polish needs a cleanup model' })

    const t = setup()
    let aborted = false
    const gate = deferred<string | null>()
    const running = t.controller.runTask('polish', (signal) => {
      signal.addEventListener('abort', () => (aborted = true))
      return gate.promise
    })
    t.controller.handleActivate('cancel')
    expect(aborted).toBe(true)
    expect(t.controller.getState().phase).toBe('idle')
    gate.resolve('too late')
    await running
    expect(t.controller.getState().message).toBeNull()
  })

  it('abandons a hold that turned out to be the start of another chord', async () => {
    const t = setup()
    t.controller.handleActivate('pushToTalk')
    await settle()
    t.controller.abandonHold()
    expect(t.controller.getState().phase).toBe('idle')
    expect(t.calls.cancel).toBe(1)

    // A locked, hands-free recording is deliberate and is left alone.
    t.controller.start('dictation')
    await settle()
    t.controller.abandonHold()
    expect(t.controller.getState().phase).toBe('listening')
  })

  it('shows a problem from outside dictation for a moment, but not over a dictation', async () => {
    const { controller } = setup()
    controller.showError(new Error('The microphone did not start'))
    expect(controller.getState()).toMatchObject({ phase: 'error', message: 'The microphone did not start' })
    await vi.advanceTimersByTimeAsync(TIMING.messageMs)
    expect(controller.getState()).toMatchObject({ phase: 'idle', message: null })

    controller.start('dictation')
    await vi.advanceTimersByTimeAsync(0)
    controller.showError(new Error('The microphone did not start'))
    expect(controller.getState()).toMatchObject({ phase: 'listening', message: null })
  })

  it('only pastes the last transcript while idle', async () => {
    const t = setup()
    t.controller.handleActivate('pasteLast')
    expect(t.calls.pasteLast).toBe(1)
    t.controller.handleActivate('pushToTalk')
    await settle()
    t.controller.handleActivate('pasteLast')
    expect(t.calls.pasteLast).toBe(1)
  })

  describe('streaming', () => {
    it('opens the stream as the key goes down, feeds it every chunk, and hands it to the pipeline', async () => {
      const t = setup({ streaming: true })
      const mic = deferred<void>()
      t.world.startGate = mic.promise
      t.world.result = { ...t.world.result, transcribedBy: 'stream' }
      t.controller.handleActivate('pushToTalk')
      // Opened before the microphone is even ready.
      expect(t.lives).toHaveLength(1)
      mic.resolve()
      await settle()
      t.world.onChunk?.(new Int16Array(1600))
      t.world.onChunk?.(new Int16Array(800))
      expect(t.lives[0]?.appended).toBe(2400)

      await vi.advanceTimersByTimeAsync(1000)
      t.controller.handleRelease('pushToTalk')
      await settle()
      expect(t.processed[0]?.live).toBe(t.lives[0]?.live)
      expect(t.history[0]?.transcribedBy).toBe('stream')
      // Done with it either way.
      expect(t.lives[0]?.cancelled).toBe(true)
    })

    it('records the file path when that won', async () => {
      const t = setup({ streaming: true })
      t.world.result = { ...t.world.result, transcribedBy: 'file' }
      t.controller.handleActivate('pushToTalk')
      await settle()
      await vi.advanceTimersByTimeAsync(1000)
      t.controller.handleRelease('pushToTalk')
      await settle()
      expect(t.history[0]?.transcribedBy).toBe('file')
    })

    it('closes the stream without committing when the dictation is cancelled', async () => {
      const t = setup({ streaming: true })
      t.controller.handleActivate('pushToTalk')
      await settle()
      t.world.onChunk?.(new Int16Array(1600))
      t.controller.cancel()
      expect(t.lives[0]?.cancelled).toBe(true)
      expect(t.processed).toHaveLength(0)
      // Chunks that straggle in after the cancel go nowhere.
      t.world.onChunk?.(new Int16Array(1600))
      expect(t.lives[0]?.appended).toBe(1600)
    })

    it('closes the stream when there was no speech', async () => {
      const t = setup({ streaming: true })
      t.world.audio = { pcm: new Int16Array(16_000), durationMs: 1000, peakLevel: 0 }
      t.controller.handleActivate('pushToTalk')
      await settle()
      await vi.advanceTimersByTimeAsync(1000)
      t.controller.handleRelease('pushToTalk')
      await settle()
      expect(t.lives[0]?.cancelled).toBe(true)
      expect(t.processed).toHaveLength(0)
    })

    it('works without streaming: nothing is opened and the pipeline gets no stream', async () => {
      const t = setup()
      t.controller.handleActivate('pushToTalk')
      await settle()
      await vi.advanceTimersByTimeAsync(1000)
      t.controller.handleRelease('pushToTalk')
      await settle()
      expect(t.processed[0]?.live).toBeNull()
    })
  })
})
