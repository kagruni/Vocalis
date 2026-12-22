import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultSettings, mergeSettings } from '@undertone/core/defaults'
import { audioKeptUntil, pcmSpoolKeptUntil } from '@undertone/core/meetings'
import type { AudioRetention } from '@undertone/core/types'
import type { MeetingCaptureCommand } from '@shared/types'
import { MeetingAudioStore } from '../src/main/meetings/audioStore'
import { MeetingRecorder } from '../src/main/meetings/recorder'
import { Database } from '../src/main/store/database'
import { AUDIO_PART_MS, AUDIO_SLICE_MS, RollingRecorder, type RecorderLike } from '../src/renderer/pill/meetingAudio'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 1, 12)

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vocalis-audio-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const files = (meetingId: string): string[] => (existsSync(join(root, meetingId)) ? readdirSync(join(root, meetingId)).sort() : [])

describe('retention dates', () => {
  const meeting = { startedAt: NOW - 2 * 60 * 60_000, endedAt: NOW }
  it('ages audio from the end of the meeting', () => {
    expect(audioKeptUntil(meeting, 30)).toBe(NOW + 30 * DAY)
    expect(audioKeptUntil(meeting, 7)).toBe(NOW + 7 * DAY)
    expect(audioKeptUntil(meeting, 'forever')).toBeNull()
    expect(audioKeptUntil(meeting, 'off')).toBe(NOW)
    expect(audioKeptUntil({ startedAt: NOW, endedAt: null }, 90)).toBe(NOW + 90 * DAY)
  })
  it('keeps the raw spool for at most seven days', () => {
    expect(pcmSpoolKeptUntil(meeting, 30)).toBe(NOW + 7 * DAY)
    expect(pcmSpoolKeptUntil(meeting, 'forever')).toBe(NOW + 7 * DAY)
    expect(pcmSpoolKeptUntil({ startedAt: NOW, endedAt: NOW }, 'off')).toBe(NOW)
  })
})

describe('MeetingAudioStore', () => {
  it('appends compressed parts and the raw spool per channel', async () => {
    const store = new MeetingAudioStore(root)
    store.appendCompressed('m-1', 'me', 0, new Uint8Array([1, 2]))
    store.appendCompressed('m-1', 'me', 0, new Uint8Array([3]))
    store.appendCompressed('m-1', 'me', 1, new Uint8Array([9]))
    store.appendCompressed('m-1', 'others', 0, new Uint8Array([4]))
    store.appendPcm('m-1', 'me', Int16Array.from([1, -1]))
    store.appendPcm('m-1', 'me', Int16Array.from([256]))
    await store.finish('m-1')

    expect(files('m-1')).toEqual(['me-0.webm', 'me-1.webm', 'me.pcm', 'others-0.webm', 'parts.json'])
    expect([...readFileSync(join(root, 'm-1', 'me-0.webm'))]).toEqual([1, 2, 3])
    // Parts are 20 minutes long now, and the folder says so.
    expect(store.partLength('m-1')).toBe(20 * 60_000)
    expect(store.parts('m-1', 'me').map((part) => [part.part, part.offsetMs, part.partMs])).toEqual([
      [0, 0, 20 * 60_000],
      [1, 20 * 60_000, 20 * 60_000],
    ])
    expect([...readFileSync(join(root, 'm-1', 'me.pcm'))]).toEqual([1, 0, 255, 255, 0, 1])
    expect(store.size('m-1')).toBe(3 + 1 + 6 + 1)
    expect(store.size('nothing-here')).toBeNull()
  })

  it('reads folders from before part lengths were recorded as thirty-minute parts, skipping empty files', async () => {
    mkdirSync(join(root, 'm-old'), { recursive: true })
    writeFileSync(join(root, 'm-old', 'others-0.webm'), new Uint8Array([1]))
    writeFileSync(join(root, 'm-old', 'others-1.webm'), new Uint8Array(0))
    writeFileSync(join(root, 'm-old', 'others-2.webm'), new Uint8Array([2]))
    const store = new MeetingAudioStore(root)
    expect(store.partLength('m-old')).toBe(30 * 60_000)
    expect(store.parts('m-old', 'others').map((part) => [part.part, part.offsetMs])).toEqual([
      [0, 0],
      [2, 60 * 60_000],
    ])
  })

  it('refuses ids, channels and parts that do not belong in a path', async () => {
    const store = new MeetingAudioStore(root)
    expect(() => store.appendCompressed('../escape', 'me', 0, new Uint8Array([1]))).toThrow('Invalid meeting id')
    store.appendCompressed('m-2', 'evil' as never, 0, new Uint8Array([1]))
    store.appendCompressed('m-2', 'me', -1, new Uint8Array([1]))
    store.appendCompressed('m-2', 'me', 1.5, new Uint8Array([1]))
    await store.finish('m-2')
    expect(existsSync(join(root, 'm-2'))).toBe(false)
  })

  it('deletes a meeting’s folder', async () => {
    const store = new MeetingAudioStore(root)
    store.appendPcm('m-3', 'me', Int16Array.from([1]))
    await store.remove('m-3')
    expect(existsSync(join(root, 'm-3'))).toBe(false)
    await store.remove('m-3') // nothing there: still fine
  })

  describe('sweep', () => {
    const write = (id: string, names: string[]): void => {
      mkdirSync(join(root, id), { recursive: true })
      for (const name of names) writeFileSync(join(root, id, name), 'x')
    }
    const ended = (daysAgo: number) => ({ startedAt: NOW - daysAgo * DAY - 3_600_000, endedAt: NOW - daysAgo * DAY })

    it('applies the retention period, drops spools after a week and clears orphans', async () => {
      const meetings: Record<string, { startedAt: number; endedAt: number | null }> = {
        fresh: ended(1),
        week: ended(8),
        old: ended(31),
        live: { startedAt: NOW - 40 * DAY, endedAt: null },
      }
      for (const id of [...Object.keys(meetings), 'orphan']) write(id, ['me-0.webm', 'me.pcm', 'others.pcm'])
      writeFileSync(join(root, 'stray-file'), 'x')

      const store = new MeetingAudioStore(root, () => NOW)
      const result = await store.sweep((id) => meetings[id] ?? null, 30, 'live')
      expect(result.removedMeetings.sort()).toEqual(['old', 'orphan'])
      expect(result.removedSpools).toBe(2)
      expect(files('fresh')).toEqual(['me-0.webm', 'me.pcm', 'others.pcm'])
      expect(files('week')).toEqual(['me-0.webm'])
      expect(files('live')).toEqual(['me-0.webm', 'me.pcm', 'others.pcm'])
      expect(existsSync(join(root, 'stray-file'))).toBe(true)
    })

    it.each<[AudioRetention, string[]]>([
      [7, ['fresh']],
      [90, ['fresh', 'month']],
      ['forever', ['ancient', 'fresh', 'month']],
      ['off', []],
    ])('with retention %s keeps %j', async (retention, kept) => {
      const meetings = { fresh: ended(1), month: ended(40), ancient: ended(400) }
      for (const id of Object.keys(meetings)) write(id, ['me-0.webm'])
      const store = new MeetingAudioStore(root, () => NOW)
      await store.sweep((id) => meetings[id as keyof typeof meetings] ?? null, retention)
      expect(readdirSync(root).sort()).toEqual(kept)
    })

    it('copes with no folder at all', async () => {
      const store = new MeetingAudioStore(join(root, 'missing'), () => NOW)
      expect(await store.sweep(() => null, 30)).toEqual({ removedMeetings: [], removedSpools: 0 })
    })
  })
})

/** Stands in for MediaRecorder: hands out whatever `emit` is given, and one last piece on stop. */
class FakeRecorder implements RecorderLike {
  state: RecorderLike['state'] = 'inactive'
  ondataavailable: RecorderLike['ondataavailable'] = null
  onstop: RecorderLike['onstop'] = null
  onerror: RecorderLike['onerror'] = null
  timeslice: number | undefined
  constructor(private readonly label: string) {}
  start(timeslice?: number): void {
    this.timeslice = timeslice
    this.state = 'recording'
  }
  emit(text: string): void {
    this.ondataavailable?.({ data: new Blob([text]) })
  }
  stop(): void {
    this.state = 'inactive'
    this.emit(`${this.label}:last`)
    this.ondataavailable?.({ data: new Blob([]) })
    this.onstop?.()
  }
}

describe('RollingRecorder', () => {
  const setup = () => {
    const recorders: FakeRecorder[] = []
    const received: [number, string][] = []
    const timers: { callback: () => void; ms: number; cleared: boolean }[] = []
    const recording = new RollingRecorder({
      create: () => {
        const recorder = new FakeRecorder(`r${recorders.length}`)
        recorders.push(recorder)
        return recorder
      },
      onData: (part, data) => received.push([part, new TextDecoder().decode(data)]),
      setTimer: (callback, ms) => {
        const timer = { callback, ms, cleared: false }
        timers.push(timer)
        return timer
      },
      clearTimer: (timer) => {
        ;(timer as { cleared: boolean }).cleared = true
      },
    })
    return { recording, recorders, received, timers }
  }

  it('records in ten-second pieces and starts a new file every thirty minutes', async () => {
    const { recording, recorders, received, timers } = setup()
    recording.start()
    expect(recorders[0]?.timeslice).toBe(AUDIO_SLICE_MS)
    expect(timers[0]?.ms).toBe(AUDIO_PART_MS)
    recorders[0]!.emit('a')
    recorders[0]!.emit('b')

    timers[0]!.callback() // thirty minutes in
    expect(recorders).toHaveLength(2)
    expect(recorders[0]!.state).toBe('inactive')
    expect(recording.currentPart).toBe(1)
    recorders[1]!.emit('c')

    await recording.stop()
    expect(received).toEqual([
      [0, 'a'],
      [0, 'b'],
      [0, 'r0:last'],
      [1, 'c'],
      [1, 'r1:last'],
    ])
    expect(timers[1]?.cleared).toBe(true)
    // Stopped for good: a late timer does not start another file.
    timers[1]!.callback()
    expect(recorders).toHaveLength(2)
  })

  it('stops cleanly when the stream already ended by itself', async () => {
    const { recording, recorders, received } = setup()
    recording.start()
    recorders[0]!.stop() // the track ended, e.g. the device was unplugged
    await recording.stop()
    expect(received).toEqual([[0, 'r0:last']])
  })
})

describe('MeetingRecorder audio', () => {
  const run = async (retention: AudioRetention) => {
    const db = new Database(':memory:')
    const store = new MeetingAudioStore(root)
    const commands: MeetingCaptureCommand[] = []
    const recorder = new MeetingRecorder({
      db,
      audio: store,
      send: (command) => {
        commands.push(command)
        return true
      },
      settings: () => mergeSettings(defaultSettings('linux'), { meetings: { audioRetentionDays: retention } }),
      transcribe: async () => ({ text: 'hello', language: 'en' }),
      languageModel: () => null,
      vocabulary: () => [],
      currentEvent: () => null,
      findEvent: () => null,
      onState: () => {},
      onSegment: () => {},
      onChanged: () => {},
      onTodosChanged: () => {},
    })
    const starting = recorder.start()
    const meetingId = (commands[0] as { meetingId: string }).meetingId
    recorder.handleEvent({ type: 'started', meetingId, systemAudio: true, warning: null })
    await starting
    recorder.handleEvent({ type: 'chunk', meetingId, channel: 'me', pcm: Int16Array.from([5, 6]).buffer })
    recorder.handleEvent({ type: 'audio', meetingId, channel: 'others', part: 0, data: new Uint8Array([7]).buffer })
    // Audio for some other meeting is ignored.
    recorder.handleEvent({ type: 'audio', meetingId: 'someone-else', channel: 'me', part: 0, data: new Uint8Array([1]).buffer })
    const stopping = recorder.stop()
    recorder.handleEvent({ type: 'stopped', meetingId })
    await stopping
    // Too late: the capture window already said it stopped.
    recorder.handleEvent({ type: 'audio', meetingId, channel: 'me', part: 0, data: new Uint8Array([1]).buffer })
    await store.finish(meetingId)
    db.close()
    return { meetingId, start: commands[0] as Extract<MeetingCaptureCommand, { type: 'start' }> }
  }

  it('saves both forms of audio while recording', async () => {
    const { meetingId, start } = await run(30)
    expect(start.keepAudio).toBe(true)
    expect(files(meetingId)).toEqual(['me.pcm', 'others-0.webm', 'parts.json'])
    expect([...readFileSync(join(root, meetingId, 'me.pcm'))]).toEqual([5, 0, 6, 0])
    expect(readdirSync(root)).toEqual([meetingId])
  })

  it('saves nothing when keeping audio is off', async () => {
    const { start } = await run('off')
    expect(start.keepAudio).toBe(false)
    expect(readdirSync(root)).toEqual([])
  })
})
