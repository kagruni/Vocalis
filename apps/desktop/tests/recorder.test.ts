import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecorderCommand } from '@shared/types'
import { RendererRecorder } from '../src/main/audio/rendererRecorder'

function setup(options: { windowReady?: boolean } = {}) {
  const commands: RecorderCommand[] = []
  const recorder = new RendererRecorder({
    send: (command) => {
      commands.push(command)
      return options.windowReady ?? true
    },
    deviceId: () => 'mic-1',
  })
  const sessionId = (): string => commands.findLast((command) => command.type === 'start')!.sessionId
  const chunk = (samples: number[]): ArrayBuffer => Int16Array.from(samples).buffer as ArrayBuffer
  return { recorder, commands, sessionId, chunk }
}

describe('RendererRecorder', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('asks the window to record and resolves when audio starts flowing', async () => {
    const t = setup()
    const started = t.recorder.start()
    expect(t.commands).toEqual([{ type: 'start', sessionId: t.sessionId(), deviceId: 'mic-1' }])
    t.recorder.handleEvent({ type: 'started', sessionId: t.sessionId() })
    await expect(started).resolves.toBeUndefined()
  })

  it('collects chunks until the window confirms it has stopped', async () => {
    const t = setup()
    const started = t.recorder.start()
    const id = t.sessionId()
    t.recorder.handleEvent({ type: 'started', sessionId: id })
    await started

    t.recorder.handleEvent({ type: 'chunk', sessionId: id, pcm: t.chunk([1, 2, 3]) })
    const stopping = t.recorder.stop()
    // The tail arrives after the stop request and must still be kept.
    t.recorder.handleEvent({ type: 'chunk', sessionId: id, pcm: t.chunk([4, 5]) })
    t.recorder.handleEvent({ type: 'stopped', sessionId: id })

    const audio = await stopping
    expect([...audio.pcm]).toEqual([1, 2, 3, 4, 5])
    expect(t.commands.at(-1)).toEqual({ type: 'stop', sessionId: id })
  })

  it('accepts chunks that arrive as views into a larger buffer', async () => {
    const t = setup()
    const started = t.recorder.start()
    const id = t.sessionId()
    t.recorder.handleEvent({ type: 'started', sessionId: id })
    await started

    const pooled = new Uint8Array(9)
    new DataView(pooled.buffer).setInt16(1, 1234, true)
    new DataView(pooled.buffer).setInt16(3, -5, true)
    const view = new Uint8Array(pooled.buffer, 1, 4) // odd offset: cannot be reinterpreted in place
    t.recorder.handleEvent({ type: 'chunk', sessionId: id, pcm: view as unknown as ArrayBuffer })

    const stopping = t.recorder.stop()
    t.recorder.handleEvent({ type: 'stopped', sessionId: id })
    expect([...(await stopping).pcm]).toEqual([1234, -5])
  })

  it('returns what it has if the window never confirms the stop', async () => {
    const t = setup()
    const started = t.recorder.start()
    const id = t.sessionId()
    t.recorder.handleEvent({ type: 'started', sessionId: id })
    await started
    t.recorder.handleEvent({ type: 'chunk', sessionId: id, pcm: t.chunk([7]) })

    const stopping = t.recorder.stop()
    await vi.advanceTimersByTimeAsync(1500)
    expect([...(await stopping).pcm]).toEqual([7])
  })

  it('passes on a microphone error', async () => {
    const t = setup()
    const started = t.recorder.start()
    t.recorder.handleEvent({ type: 'error', sessionId: t.sessionId(), message: 'Microphone access was denied' })
    await expect(started).rejects.toThrow('Microphone access was denied')
  })

  it('fails fast when the window is not there, and after a timeout when it never answers', async () => {
    await expect(setup({ windowReady: false }).recorder.start()).rejects.toThrow('not ready')

    const t = setup()
    const started = t.recorder.start()
    const failure = expect(started).rejects.toThrow('did not start')
    await vi.advanceTimersByTimeAsync(8000)
    await failure
    expect(t.commands.at(-1)?.type).toBe('cancel')
  })

  it('rejects a pending start when cancelled and ignores the old session afterwards', async () => {
    const t = setup()
    const started = t.recorder.start()
    const id = t.sessionId()
    t.recorder.cancel()
    await expect(started).rejects.toThrow('cancelled')
    expect(t.commands.at(-1)).toEqual({ type: 'cancel', sessionId: id })

    // Late events from the cancelled session must not leak into the next recording.
    const next = t.recorder.start()
    t.recorder.handleEvent({ type: 'chunk', sessionId: id, pcm: t.chunk([9, 9]) })
    t.recorder.handleEvent({ type: 'started', sessionId: t.sessionId() })
    await next
    const stopping = t.recorder.stop()
    t.recorder.handleEvent({ type: 'stopped', sessionId: t.sessionId() })
    expect((await stopping).pcm.length).toBe(0)
  })

  it('returns empty audio when stopped without ever starting', async () => {
    const audio = await setup().recorder.stop()
    expect(audio).toMatchObject({ durationMs: 0, peakLevel: 0 })
  })
})
