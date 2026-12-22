import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeWav } from '@undertone/core/audio'
import { isGapMarker } from '@undertone/core/meetings'
import type { LanguageModel, Transcription } from '@undertone/core/providers'
import { RealtimeTranscriber } from '@undertone/core/streaming'
import type { Prompt } from '@undertone/core/prompts'
import type { CalendarEvent } from '@undertone/core/types'
import { Repository } from '../src/lib/db/repository'
import { endOrphanedRecording, Notetaker, type NotetakerDeps } from '../src/lib/meetings/notetaker'
import { nativeRealtimeConnect } from '../src/lib/meetings/realtimeSocket'
import { FakeCapture, StandInRealtime, join16, ms, silence, tempAudioFiles, tone, until, writeMeetingFolder } from './meetingHelpers'
import { nodeDriver } from './nodeDriver'

const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime()

const NOTES = `<title>Roof repair plan</title>
<notes>
Agreed to fix the roof.

## Key points
- Quote by Friday
</notes>
<action_items>
- Ana: send the quote
- Me: book the scaffolding
</action_items>`

let driver: ReturnType<typeof nodeDriver>
let repository: Repository
let audio: ReturnType<typeof tempAudioFiles>
let clock: number

beforeEach(async () => {
  driver = nodeDriver()
  clock = NOW
  repository = await Repository.open(driver, { newId: randomUUID, now: () => clock })
  audio = tempAudioFiles()
})
afterEach(() => {
  driver.close()
  audio.cleanup()
})

function model(reply: string | Error = NOTES): LanguageModel & { prompts: Prompt[] } {
  const prompts: Prompt[] = []
  return {
    label: 'stand-in',
    prompts,
    complete: async (prompt) => {
      prompts.push(prompt)
      if (reply instanceof Error) throw reply
      return reply
    },
    chat: async () => '',
  }
}

function folderManifest(meetingId: string, recordedMs: number) {
  return { version: 1, meetingId, title: '', sampleRate: 16_000, startedAt: NOW, state: 'stopped' as const, recordedMs, partMs: 60_000, gaps: [] }
}

function setup(patch: Partial<NotetakerDeps> = {}) {
  const capture = new FakeCapture()
  const transcribed: number[] = []
  const notesModel = model()
  const changed: string[] = []
  const deps: NotetakerDeps = {
    store: repository.meetings,
    capture,
    audio: audio.files,
    language: () => 'auto',
    transcribe: async (request): Promise<Transcription> => {
      // The WAV's length tells the pieces apart.
      transcribed.push(request.wav.length)
      return { text: `piece ${transcribed.length}`, language: 'en' }
    },
    languageModel: () => notesModel,
    vocabulary: async () => ['Kovac'],
    currentEvent: async () => null,
    findEvent: async () => null,
    onChanged: (id) => changed.push(id),
    now: () => clock,
    ...patch,
  }
  return { notetaker: new Notetaker(deps), capture, transcribed, notesModel, changed }
}

describe('the Notetaker, transcribing recorded pieces (streaming off)', () => {
  it('records, transcribes in order, skips silence, and writes notes, title and action items', async () => {
    const { notetaker, capture, transcribed, notesModel } = setup()
    const meeting = await notetaker.start()
    expect(notetaker.getState()).toMatchObject({ status: 'recording', meetingId: meeting.id, streaming: false })
    expect(capture.started).toMatchObject({ meetingId: meeting.id, startedAt: NOW })
    expect(meeting.title).toMatch(/^Meeting on /)

    // 25 s of speech with a pause at 20 s, 30 s of silence, then 10 s of speech.
    capture.audio(join16(tone(19_500), silence(1_000), tone(4_500)))
    capture.audio(silence(30_000))
    capture.audio(tone(10_000))
    clock += 70_000
    await notetaker.stop()

    const detail = await repository.meetings.getMeetingDetail(meeting.id)
    expect(detail?.segments.map((segment) => segment.text)).toEqual(['piece 1', 'piece 2', 'piece 3'])
    // Every piece of pure silence was skipped rather than sent.
    expect(transcribed).toHaveLength(3)
    expect(detail?.segments.every((segment, index, all) => index === 0 || segment.startMs >= (all[index - 1]?.endMs ?? 0))).toBe(true)
    expect(detail).toMatchObject({ status: 'ready', title: 'Roof repair plan', endedAt: NOW + 70_000, error: null })
    expect(detail?.summary).toContain('## Key points')
    expect(detail?.todos.map((todo) => [todo.owner, todo.text])).toEqual(
      expect.arrayContaining([
        ['Ana', 'send the quote'],
        ['Me', 'book the scaffolding'],
      ]),
    )
    // The phone's prompt: one microphone, no "Me"/"Others" labels.
    expect(notesModel.prompts[0]?.system).toContain('One microphone picked up everyone in the room')
    expect(notesModel.prompts[0]?.user).toContain('[00:00] piece 1')
    expect(notesModel.prompts[0]?.user).toContain('Glossary: Kovac')
    expect(notetaker.getState().status).toBe('idle')
    expect(capture.stopped).toBe(1)
  })

  it('pauses for a call: nothing spans the gap, the transcript marks it, later times include it', async () => {
    const { notetaker, capture } = setup()
    const meeting = await notetaker.start({ title: 'Site visit' })
    capture.audio(tone(5_000))
    capture.emit({ type: 'paused', reason: 'Recording paused because a phone call started', recordedMs: capture.recordedMs })
    expect(notetaker.getState()).toMatchObject({ status: 'paused', pausedReason: 'Recording paused because a phone call started' })
    // Audio that slips through while paused is not used.
    capture.emit({ type: 'audio', pcm: tone(1_000) })
    capture.emit({ type: 'resumed', gapMs: 95_000, recordedMs: capture.recordedMs })
    expect(notetaker.getState().status).toBe('recording')
    capture.audio(tone(5_000))
    await notetaker.stop()

    const segments = await repository.meetings.listSegments(meeting.id)
    expect(segments.map((segment) => [segment.startMs, segment.text])).toEqual([
      [0, 'piece 1'],
      [5_000, '(Recording paused for 1 min 35 s: phone call)'],
      [100_000, 'piece 2'],
    ])
    // A title the user gave is kept.
    expect((await repository.meetings.getMeeting(meeting.id))?.title).toBe('Site visit')
  })

  it('starts paused when a call is already going on', async () => {
    const { notetaker, capture } = setup()
    capture.start = async (options) => {
      capture.started = options
      capture.emit({ type: 'paused', reason: 'Phone call', recordedMs: 0 })
    }
    await notetaker.start()
    expect(notetaker.getState()).toMatchObject({ status: 'paused', pausedReason: 'Phone call' })
    capture.emit({ type: 'resumed', gapMs: 4_000, recordedMs: 0 })
    expect(notetaker.getState().status).toBe('recording')
    capture.audio(tone(3_000))
    await notetaker.stop()
  })

  it('stops when the Live Activity or notification asks, and when capture fails for good', async () => {
    const first = setup()
    await first.notetaker.start()
    first.capture.audio(tone(2_000))
    first.capture.emit({ type: 'stopRequested' })
    await until(() => first.notetaker.getState().status === 'idle')
    expect(first.capture.stopped).toBe(1)

    const second = setup()
    await second.notetaker.start()
    second.capture.audio(tone(2_000))
    second.capture.emit({ type: 'failed', message: 'The microphone went away' })
    await until(() => second.notetaker.getState().status === 'idle')
    expect(second.capture.stopped).toBe(1)
  })

  it('leaves no meeting behind when the microphone does not start', async () => {
    const { notetaker, capture } = setup()
    capture.failStart = new Error('Microphone access has not been granted')
    await expect(notetaker.start()).rejects.toThrow('Microphone access has not been granted')
    expect(await repository.meetings.listMeetings()).toEqual([])
    expect(notetaker.getState()).toMatchObject({ status: 'idle', message: 'Microphone access has not been granted' })
  })

  it('files the meeting under the calendar event happening now', async () => {
    const event: CalendarEvent = {
      id: 'evt-1',
      title: 'Quarterly review',
      startAt: NOW - 60_000,
      endAt: NOW + 3_600_000,
      allDay: false,
      location: 'Room 4',
      meetingUrl: null,
      attendees: ['Ana', 'Jo'],
      people: [{ name: 'Ana', email: 'ana@example.com' }],
    }
    const { notetaker, capture } = setup({ currentEvent: async () => event })
    const meeting = await notetaker.start()
    expect(meeting).toMatchObject({ title: 'Quarterly review', calendarEventId: 'evt-1', participants: ['Ana', 'Jo'] })
    capture.audio(tone(3_000))
    await notetaker.stop()
    // The event's title is final; the generated one does not replace it.
    expect((await repository.meetings.getMeeting(meeting.id))?.title).toBe('Quarterly review')
    expect((await driver.all<{ email: string }>('SELECT email FROM people')).map((row) => row.email)).toEqual(['ana@example.com'])
  })

  it('keeps the audio when some of it could not be transcribed, and transcribes it again on request', async () => {
    let failing = true
    let calls = 0
    const { notetaker, capture } = setup({
      transcribe: async () => {
        calls++
        if (failing && calls >= 2) throw new Error('503 Service Unavailable')
        return { text: `piece ${calls}`, language: 'en' }
      },
    })
    const meeting = await notetaker.start()
    // The fake capture does not write files; put the recording where the native side would.
    const recording = join16(tone(19_500), silence(1_000), tone(19_500), silence(1_000))
    writeMeetingFolder(audio.root, folderManifest(meeting.id, 41_000), recording)
    capture.audio(recording)
    await notetaker.stop()

    // Piece 2 failed, and failed again when stopping (call 3).
    expect(calls).toBe(3)
    let stored = await repository.meetings.getMeeting(meeting.id)
    expect(stored?.error).toBe('Part of the audio could not be transcribed: 503 Service Unavailable')
    expect(existsSync(join(audio.root, meeting.id))).toBe(true)
    expect(await audio.files.untranscribed(meeting.id)).toEqual([expect.objectContaining({ error: '503 Service Unavailable' })])
    expect(await notetaker.pruneAudio()).toBe(0)

    failing = false
    await notetaker.recover(meeting.id, { fromStart: true })
    await notetaker.separated(meeting.id)
    stored = await repository.meetings.getMeeting(meeting.id)
    expect(stored).toMatchObject({ status: 'ready', error: null })
    expect((await repository.meetings.listSegments(meeting.id)).map((segment) => segment.text)).toEqual(['piece 4', 'piece 5'])
    expect(existsSync(join(audio.root, meeting.id))).toBe(false)
  })

  it('tries a failed piece again when stopping, in its place in the transcript', async () => {
    let calls = 0
    const { notetaker, capture } = setup({
      transcribe: async () => {
        calls++
        if (calls === 2) throw new Error('timeout')
        return { text: `piece ${calls}`, language: 'en' }
      },
    })
    const meeting = await notetaker.start()
    const recording = join16(tone(19_500), silence(1_000), tone(19_500), silence(1_000), tone(5_000))
    writeMeetingFolder(audio.root, folderManifest(meeting.id, 46_000), recording)
    capture.audio(recording)
    await notetaker.stop()
    await notetaker.separated(meeting.id)

    expect((await repository.meetings.listSegments(meeting.id)).map((segment) => segment.text)).toEqual(['piece 1', 'piece 4', 'piece 3'])
    expect(await repository.meetings.getMeeting(meeting.id)).toMatchObject({ status: 'ready', error: null })
    expect(existsSync(join(audio.root, meeting.id))).toBe(false)
  })

  it('still reports a failed piece whose audio is not on disk, without keeping an empty folder', async () => {
    let calls = 0
    const { notetaker, capture } = setup({
      transcribe: async () => {
        calls++
        if (calls === 2) throw new Error('503 Service Unavailable')
        return { text: `piece ${calls}`, language: 'en' }
      },
    })
    const meeting = await notetaker.start()
    capture.audio(join16(tone(19_500), silence(1_000), tone(5_000)))
    await notetaker.stop()
    await notetaker.separated(meeting.id)
    expect(calls).toBe(2)
    expect((await repository.meetings.getMeeting(meeting.id))?.error).toBe('Part of the audio could not be transcribed: 503 Service Unavailable')
    expect(existsSync(join(audio.root, meeting.id))).toBe(false)
  })

  describe('keeps the audio whatever else goes wrong while some of it is untranscribed', () => {
    const failingService = async (): Promise<Transcription> => {
      throw new Error('503 Service Unavailable')
    }
    const record = async (patch: Partial<NotetakerDeps>, pieces: 'all fail' | 'one fails') => {
      let calls = 0
      const { notetaker, capture } = setup({
        ...patch,
        transcribe:
          pieces === 'all fail'
            ? failingService
            : async () => {
                calls++
                if (calls >= 2) throw new Error('503 Service Unavailable')
                return { text: `piece ${calls}`, language: 'en' }
              },
      })
      const meeting = await notetaker.start()
      const recording = join16(tone(19_500), silence(1_000), tone(9_500))
      writeMeetingFolder(audio.root, folderManifest(meeting.id, 30_000), recording)
      capture.audio(recording)
      await notetaker.stop()
      // What a later launch does first.
      expect(await notetaker.pruneAudio()).toBe(0)
      expect(existsSync(join(audio.root, meeting.id))).toBe(true)
      return { notetaker, meeting: (await repository.meetings.getMeeting(meeting.id))! }
    }

    it('when nothing could be transcribed', async () => {
      const { meeting } = await record({}, 'all fail')
      expect(meeting).toMatchObject({ status: 'failed', error: 'Nothing could be transcribed: 503 Service Unavailable' })
      // Finishing it later transcribes the whole recording.
      const later = setup().notetaker
      await later.recover(meeting.id)
      await later.separated(meeting.id)
      expect((await repository.meetings.listSegments(meeting.id)).map((segment) => segment.text)).toEqual(['piece 1', 'piece 2'])
      expect(await repository.meetings.getMeeting(meeting.id)).toMatchObject({ status: 'ready', error: null })
      expect(existsSync(join(audio.root, meeting.id))).toBe(false)
    })

    it('when the notes model is switched off', async () => {
      const { meeting } = await record({ languageModel: () => null }, 'one fails')
      expect(meeting.error).toBe('Notes were not written because the cleanup model is switched off in Settings.')
    })

    it('when the notes could not be written', async () => {
      const { meeting } = await record({ languageModel: () => model(new Error('overloaded')) }, 'one fails')
      expect(meeting.error).toContain('The notes could not be written (overloaded)')
    })
  })

  it('always ends the session, even when writing up fails', async () => {
    let failUpdates = false
    const store = Object.assign(Object.create(repository.meetings) as typeof repository.meetings, {
      updateMeeting: async (...args: Parameters<typeof repository.meetings.updateMeeting>) => {
        if (failUpdates) throw new Error('disk I/O error')
        return repository.meetings.updateMeeting(...args)
      },
    })
    const { notetaker, capture } = setup({ store })
    const first = await notetaker.start()
    capture.audio(tone(3_000))
    failUpdates = true
    await expect(notetaker.stop()).rejects.toThrow('disk I/O error')
    expect(notetaker.getState()).toMatchObject({ status: 'idle', meetingId: null })
    // The meeting is left to be finished later, and a new one can start.
    failUpdates = false
    expect((await notetaker.unfinished()).map((item) => item.meeting.id)).toEqual([first.id])
    const second = await notetaker.start()
    expect(second.id).not.toBe(first.id)
    await notetaker.stop()
  })

  it('keeps audio written before a pause that arrives after it, and nothing recorded during it (Android)', async () => {
    const { notetaker, capture, transcribed } = setup()
    await notetaker.start()
    capture.audio(tone(1_000))
    // The recorder wrote 100 ms more, then paused; that audio is delivered after the pause.
    capture.emit({ type: 'paused', reason: 'Phone call', recordedMs: 1_100 })
    capture.emit({ type: 'audio', pcm: tone(100), recordedMs: 1_100 })
    // Sent while paused, never written.
    capture.emit({ type: 'audio', pcm: tone(100), recordedMs: 1_200 })
    capture.recordedMs = 1_100
    capture.emit({ type: 'resumed', gapMs: 30_000, recordedMs: 1_100 })
    capture.audio(tone(2_000))
    await notetaker.stop()
    expect(transcribed).toEqual([encodeWav(tone(1_100)).length, encodeWav(tone(2_000)).length])
  })
  it('reports the notes model being off, and a failed notes request, without losing the transcript', async () => {
    const off = setup({ languageModel: () => null })
    const meeting = await off.notetaker.start()
    off.capture.audio(tone(3_000))
    await off.notetaker.stop()
    expect(await repository.meetings.getMeeting(meeting.id)).toMatchObject({
      status: 'ready',
      error: 'Notes were not written because the cleanup model is switched off in Settings.',
    })

    const failing = setup({ languageModel: () => model(new Error('overloaded')) })
    const second = await failing.notetaker.start()
    failing.capture.audio(tone(3_000))
    await failing.notetaker.stop()
    expect((await repository.meetings.getMeeting(second.id))?.error).toContain('The notes could not be written (overloaded)')
    // Writing them again works from the stored transcript.
    const retry = setup()
    await retry.notetaker.regenerate(second.id)
    expect(await repository.meetings.getMeeting(second.id)).toMatchObject({ status: 'ready', error: null })
    expect(retry.notesModel.prompts).toHaveLength(1)
  })

  it('marks a meeting where nothing was said as failed', async () => {
    const { notetaker, capture, transcribed } = setup()
    const meeting = await notetaker.start()
    capture.audio(silence(10_000))
    await notetaker.stop()
    expect(transcribed).toEqual([])
    expect(await repository.meetings.getMeeting(meeting.id)).toMatchObject({ status: 'failed', error: 'No speech was captured in this meeting.' })
  })

  it('renaming during the recording keeps the user’s title and updates the indicator', async () => {
    const { notetaker, capture } = setup()
    const meeting = await notetaker.start()
    notetaker.titleWasEdited(meeting.id, 'Budget')
    await repository.meetings.updateMeeting(meeting.id, { title: 'Budget' })
    expect(capture.titles).toEqual(['Budget'])
    capture.audio(tone(3_000))
    await notetaker.stop()
    expect((await repository.meetings.getMeeting(meeting.id))?.title).toBe('Budget')
  })
})

describe('the Notetaker, streaming through the realtime service', () => {
  it('streams speech over React Native’s WebSocket with the key in the Authorization header', async () => {
    const server = new StandInRealtime()
    const transcriber = new RealtimeTranscriber({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-live-transcribe',
      connect: nativeRealtimeConnect(server.Socket),
    })
    const fileCalls: number[] = []
    const { notetaker, capture } = setup({
      openStream: (options) => transcriber.start(options),
      transcribe: async (request) => {
        fileCalls.push(request.wav.length)
        return { text: 'from file', language: null }
      },
    })
    const partials: string[] = []
    notetaker.subscribe((state) => state.partial && partials.push(state.partial))
    const meeting = await notetaker.start()
    expect(notetaker.getState().streaming).toBe(true)

    capture.audio(join16(tone(2_000), silence(1_000), tone(1_500), silence(1_000)))
    await until(() => notetaker.getState().segments.length === 2)
    capture.emit({ type: 'paused', reason: 'Recording paused because Siri is listening', recordedMs: capture.recordedMs })
    capture.emit({ type: 'resumed', gapMs: 12_000, recordedMs: capture.recordedMs })
    capture.audio(join16(tone(2_000), silence(200)))
    await notetaker.stop()

    expect(server.sockets[0]?.url).toBe('wss://api.openai.com/v1/realtime?intent=transcription')
    expect(server.sockets[0]?.headers).toEqual({ Authorization: 'Bearer sk-test' })
    const segments = await repository.meetings.listSegments(meeting.id)
    expect(segments.map((segment) => segment.text)).toEqual(['turn 1', 'turn 2', '(Recording paused for 12 s: Siri)', 'turn 3'])
    // The turn after the pause is placed after it on the meeting's clock.
    const after = segments[3]
    expect(after && after.startMs).toBeGreaterThanOrEqual(5_500 + 12_000 - 300)
    expect(fileCalls).toEqual([])
    expect(partials).toContain('turn')
    expect(segments.filter((segment) => isGapMarker(segment.text))).toHaveLength(1)
  })
})

describe('meetings a crash cut short', () => {
  it('finds them, transcribes only what the transcript lacks, marks the pause, and writes the notes', async () => {
    const { notetaker, transcribed } = setup()
    // The app died 50 s into the recording: 20 s were transcribed live, then a 30 s call pause
    // came and went, and 30 s more were recorded.
    const meeting = await repository.meetings.createMeeting({ title: 'Meeting on Dec 2, 10:00 AM', startedAt: NOW })
    await repository.meetings.addSegment(meeting.id, { speaker: 'me', startMs: 0, endMs: 19_500, text: 'live part', speakerId: null })
    const recording = join16(tone(19_500), silence(500), tone(10_000), silence(1_000), tone(19_000))
    writeMeetingFolder(
      audio.root,
      { version: 1, meetingId: meeting.id, title: meeting.title, sampleRate: 16_000, startedAt: NOW, state: 'recording', recordedMs: 30_000, partMs: 60_000, gaps: [{ atMs: 20_000, gapMs: 30_000, reason: 'phone call' }] },
      recording,
      { truncateBytes: 1 },
    )

    const found = await notetaker.unfinished()
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ recordedMs: 50_000, transcribedMs: 19_500 })

    await notetaker.recover(meeting.id)
    await notetaker.separated(meeting.id)
    const segments = await repository.meetings.listSegments(meeting.id)
    expect(segments.map((segment) => [segment.startMs, segment.text])).toEqual([
      [0, 'live part'],
      [20_000, '(Recording paused for 30 s: phone call)'],
      [50_000, 'piece 1'],
      // Thirty seconds without a pause long enough to cut at: cut at the 30 s limit.
      [75_050, 'piece 2'],
    ])
    expect(transcribed).toHaveLength(2)
    const stored = await repository.meetings.getMeeting(meeting.id)
    // The made-up title gives way to the generated one; the end time comes from the audio.
    expect(stored).toMatchObject({ status: 'ready', title: 'Roof repair plan', endedAt: NOW + 80_000 })
    expect(existsSync(join(audio.root, meeting.id))).toBe(false)
    expect(await notetaker.unfinished()).toEqual([])
  })

  it('fills the gap a failed piece left before the crash, and keeps going after the last line', async () => {
    let calls = 0
    const first = setup({
      transcribe: async () => {
        calls++
        if (calls === 2) throw new Error('503 Service Unavailable')
        return { text: `live ${calls}`, language: 'en' }
      },
    })
    const meeting = await first.notetaker.start({ title: 'Standup' })
    const recording = join16(tone(19_500), silence(1_000), tone(19_500), silence(1_000), tone(19_500), silence(1_000), tone(8_000))
    writeMeetingFolder(audio.root, { ...folderManifest(meeting.id, 0), state: 'recording' }, recording)
    first.capture.audio(recording)
    await until(async () => (await repository.meetings.listSegments(meeting.id)).length === 2)
    // The failed piece is on disk before anything else happens.
    await until(() => existsSync(join(audio.root, meeting.id, 'untranscribed.json')))
    expect(JSON.parse(readFileSync(join(audio.root, meeting.id, 'untranscribed.json'), 'utf8')).spans).toHaveLength(1)
    // ...and then the app is killed. The next launch finishes the meeting.
    const next = setup()
    expect(await next.notetaker.unfinished()).toHaveLength(1)
    await next.notetaker.recover(meeting.id)
    await next.notetaker.separated(meeting.id)
    const segments = await repository.meetings.listSegments(meeting.id)
    expect(segments.map((segment) => segment.text)).toEqual(['live 1', 'piece 1', 'live 3', 'piece 2'])
    expect(segments.every((segment, index, all) => index === 0 || segment.startMs >= (all[index - 1]?.endMs ?? 0))).toBe(true)
    expect(await repository.meetings.getMeeting(meeting.id)).toMatchObject({ status: 'ready', error: null })
    expect(existsSync(join(audio.root, meeting.id))).toBe(false)
  })

  it('leaves a recording this JavaScript instance owns alone when the provider mounts again, and ends an orphan', async () => {
    const { notetaker } = setup()
    const meeting = await notetaker.start()
    const native = { stops: 0, meetingId: meeting.id as string | null, status: () => ({ recording: true, meetingId: native.meetingId }), stopAsync: async () => void native.stops++ }
    // Mounted at launch, then again after Android recreates the Activity.
    expect(await endOrphanedRecording(native)).toBe(false)
    expect(await endOrphanedRecording(native)).toBe(false)
    expect(native.stops).toBe(0)
    expect(notetaker.getState().status).toBe('recording')
    // A recording no Notetaker here owns (the JavaScript that started it was reloaded).
    native.meetingId = 'from-before-a-reload'
    expect(await endOrphanedRecording(native)).toBe(true)
    expect(native.stops).toBe(1)
    native.meetingId = meeting.id
    await notetaker.stop()
    expect(await endOrphanedRecording(native)).toBe(true)
  })

  it('can discard them, keeping what was transcribed', async () => {
    const { notetaker } = setup()
    const meeting = await repository.meetings.createMeeting({ title: 'Cut short', startedAt: NOW })
    await repository.meetings.addSegment(meeting.id, { speaker: 'me', startMs: 0, endMs: 1000, text: 'hello', speakerId: null })
    writeMeetingFolder(audio.root, { version: 1, meetingId: meeting.id, title: '', sampleRate: 16_000, startedAt: NOW, state: 'recording', recordedMs: 0, partMs: 60_000, gaps: [] }, tone(2_000))
    await notetaker.discard(meeting.id)
    expect(await repository.meetings.getMeeting(meeting.id)).toMatchObject({ status: 'ready' })
    expect(existsSync(join(audio.root, meeting.id))).toBe(false)
  })

  it('prunes audio folders whose meeting is gone or finished', async () => {
    const { notetaker } = setup()
    const unfinished = await repository.meetings.createMeeting({ title: 'Unfinished', startedAt: NOW })
    const manifest = (meetingId: string) => ({ version: 1, meetingId, title: '', sampleRate: 16_000, startedAt: NOW, state: 'stopped' as const, recordedMs: 0, partMs: 60_000, gaps: [] })
    writeMeetingFolder(audio.root, manifest(unfinished.id), tone(100))
    writeMeetingFolder(audio.root, manifest('deleted-meeting'), tone(100))
    expect(await notetaker.pruneAudio()).toBe(1)
    expect(await audio.files.list()).toEqual([unfinished.id])
  })

  it('ignores the meeting being recorded right now', async () => {
    const { notetaker } = setup()
    const meeting = await notetaker.start()
    expect(await notetaker.unfinished()).toEqual([])
    await expect(notetaker.recover(meeting.id)).rejects.toThrow('still being recorded')
    await notetaker.stop()
  })
})
