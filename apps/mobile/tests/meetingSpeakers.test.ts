import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { isGapMarker } from '@undertone/core/meetings'
import type { LanguageModel, Transcription } from '@undertone/core/providers'
import type { Prompt } from '@undertone/core/prompts'
import { DIARIZE_MODEL, DIARIZE_SHUTDOWN_AT } from '@undertone/core/speakers'
import { Repository } from '../src/lib/db/repository'
import { Notetaker, SEPARATION_AUDIO_DAYS, type NotetakerDeps } from '../src/lib/meetings/notetaker'
import { notesMissSpeakers, phoneSeparator, RoomSpeakers, separationSetting, type SeparatorChoice } from '../src/lib/meetings/speakers'
import { FakeCapture, join16, silence, tempAudioFiles, tone, until, writeMeetingFolder } from './meetingHelpers'
import { nodeDriver } from './nodeDriver'

const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime()

// A stand-in for OpenAI's speaker-labelling transcription: answers each request with the next
// prepared list of segments (times within the uploaded piece). Never a real provider.
interface DiarizeRequest {
  model: string | null
  file: string | null
  known: string[]
  bytes: number
}
let server: Server
let baseUrl: string
let received: DiarizeRequest[] = []
let answers: ({ speaker: string; start: number; end: number; text: string }[] | 'fail')[] = []

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1')
      const field = (name: string): string[] => [...body.matchAll(new RegExp(`name="${name.replace(/[[\]]/g, '\\$&')}"\\r\\n\\r\\n([^\\r]*)`, 'g'))].map((match) => match[1]!)
      received.push({ model: field('model')[0] ?? null, file: /filename="([^"]+)"/.exec(body)?.[1] ?? null, known: field('known_speaker_names[]'), bytes: body.length })
      const answer = answers.shift() ?? []
      if (answer === 'fail') {
        response.writeHead(503, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'Stand-in is overloaded.' } }))
        return
      }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ text: answer.map((line) => line.text).join(' '), segments: answer.map((line, index) => ({ id: `seg_${index}`, type: 'transcript.text.segment', ...line })) }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})

let driver: ReturnType<typeof nodeDriver>
let repository: Repository
let audio: ReturnType<typeof tempAudioFiles>
let clock: number

beforeEach(async () => {
  driver = nodeDriver()
  clock = NOW
  repository = await Repository.open(driver, { newId: randomUUID, now: () => clock })
  audio = tempAudioFiles()
  received = []
  answers = []
})
afterEach(() => {
  driver.close()
  audio.cleanup()
})

const NOTES = `<title>Roof repair plan</title>
<notes>
Speaker 2 agreed to fix the roof.
</notes>
<action_items>
- Ana: send the quote
</action_items>`

/** The cleanup model: notes, name suggestions and translations, each recognised by its prompt. */
function model(options: { suggest?: string; translate?: (lines: { id: number; text: string }[]) => unknown; fail?: boolean } = {}): LanguageModel & { prompts: Prompt[] } {
  const prompts: Prompt[] = []
  return {
    label: 'stand-in',
    prompts,
    complete: async (prompt) => {
      prompts.push(prompt)
      if (prompt.system.includes('You translate a live meeting transcript')) {
        if (options.fail) throw new Error('model offline')
        const request = JSON.parse(prompt.user) as { lines: { id: number; text: string }[] }
        return JSON.stringify(options.translate?.(request.lines) ?? { lines: request.lines.map((line) => ({ id: line.id, original: line.text, text: `EN ${line.text}`, sourceLanguage: 'es', alreadyInTarget: false })) })
      }
      if (prompt.system.includes('You work out who is speaking')) return options.suggest ?? '{"speakers":[]}'
      return NOTES
    },
    chat: async () => '',
  }
}

function setup(options: { separator?: () => SeparatorChoice; model?: ReturnType<typeof model>; patch?: Partial<NotetakerDeps> } = {}) {
  const capture = new FakeCapture()
  const notesModel = options.model ?? model()
  let count = 0
  let notetaker: Notetaker | null = null
  const speakers = new RoomSpeakers({
    store: repository.meetings,
    audio: audio.files,
    separator: options.separator ?? (() => ({ baseUrl, apiKey: 'sk-test' })),
    languageModel: () => notesModel,
    translate: (...args) => notetaker!.translateLines(...args),
  })
  const deps: NotetakerDeps = {
    store: repository.meetings,
    capture,
    audio: audio.files,
    language: () => 'auto',
    transcribe: async (): Promise<Transcription> => ({ text: `pieza ${++count}`, language: 'es' }),
    languageModel: () => notesModel,
    vocabulary: async () => [],
    currentEvent: async () => null,
    findEvent: async () => null,
    now: () => clock,
    speakers,
    translationWindowMs: 0,
    ...options.patch,
  }
  notetaker = new Notetaker(deps)
  return { notetaker, capture, notesModel, speakers }
}

/** Records `pcm` as a meeting, with the folder the native recorder would leave. */
async function record(notetaker: Notetaker, capture: FakeCapture, pcm: Int16Array, gaps: { atMs: number; gapMs: number }[] = []): Promise<string> {
  const meeting = await notetaker.start({ title: 'Site visit' })
  capture.audio(pcm)
  const recordedMs = pcm.length / 16
  writeMeetingFolder(audio.root, { version: 1, meetingId: meeting.id, title: 'Site visit', sampleRate: 16_000, startedAt: NOW, state: 'stopped', recordedMs, partMs: 60_000, gaps }, pcm)
  return meeting.id
}

describe('telling the voices apart after a phone meeting', () => {
  it('writes the notes first, then separates, names voices the transcript makes clear, offers notes with the names, and deletes the recording', async () => {
    answers = [
      [
        { speaker: 'A', start: 0.5, end: 9, text: 'Hola, soy Ana.' },
        { speaker: 'B', start: 10, end: 24, text: 'Hola Ana, empecemos.' },
      ],
    ]
    const { notetaker, capture, notesModel } = setup({ model: model({ suggest: '{"speakers":[{"label":"Speaker 1","name":"Ana","evidence":"soy Ana"}]}' }) })
    const id = await record(notetaker, capture, join16(tone(12_000), silence(1_000), tone(12_000)))
    const states: (string | null)[] = []
    const unsubscribe = notetaker.subscribe((state) => states.push(state.step))
    await notetaker.stop()
    unsubscribe()
    // The meeting is ready with its notes before the voices are told apart.
    expect(states).toEqual(expect.arrayContaining(['transcript', 'notes']))
    expect(await repository.meetings.getMeeting(id)).toMatchObject({ status: 'ready', summary: expect.stringContaining('agreed to fix the roof') })
    const firstNotes = notesModel.prompts.find((prompt) => prompt.system.includes('One microphone picked up everyone'))!
    expect(firstNotes.user).toContain('[00:00] pieza 1')
    await notetaker.separated(id)

    // One request with the whole (short) recording as WAV, to the speaker model.
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ model: DIARIZE_MODEL, file: 'meeting-0s.wav', known: [] })

    let detail = (await repository.meetings.getMeetingDetail(id))!
    expect(detail).toMatchObject({ speakerStatus: 'done', speakerMessage: null, status: 'ready' })
    expect(detail.segments.map((segment) => [segment.startMs, segment.text])).toEqual([
      [500, 'Hola, soy Ana.'],
      [10_000, 'Hola Ana, empecemos.'],
    ])
    // A suggested name stays a label until confirmed; the other voice is numbered.
    expect(detail.speakers?.map((speaker) => [speaker.displayName, speaker.nameSource, speaker.channel])).toEqual([
      ['Ana', 'suggested', 'me'],
      ['Speaker 2', null, 'me'],
    ])
    // The notes were written without the names, so writing them again is offered, and uses them.
    expect(notesMissSpeakers(detail, detail.speakers ?? [])).toBe(true)
    await notetaker.regenerate(id)
    detail = (await repository.meetings.getMeetingDetail(id))!
    expect(notesMissSpeakers(detail, detail.speakers ?? [])).toBe(false)
    const notesPrompt = notesModel.prompts.filter((prompt) => prompt.system.includes('One microphone picked up everyone')).at(-1)!
    expect(notesPrompt.user).toContain('[00:00] Ana: Hola, soy Ana.')
    expect(notesPrompt.user).toContain('Speakers named in the transcript: Ana, Speaker 2')
    expect(Object.values(detail.notesNames ?? {})).toEqual(['Ana', 'Speaker 2'])
    // The recording has done its jobs.
    expect(existsSync(join(audio.root, id))).toBe(false)
  })

  it('cuts the recording at pauses and keeps the pause in the transcript', async () => {
    const store = repository.meetings
    const meeting = await store.createMeeting({ title: 'Long one', startedAt: NOW })
    await store.addSegment(meeting.id, { speaker: 'me', startMs: 0, endMs: 5_000, text: 'live one', speakerId: null })
    await store.addSegment(meeting.id, { speaker: 'me', startMs: 5_000, endMs: 100_000, text: '(Recording paused for 1 min 35 s: phone call)', speakerId: null })
    await store.addSegment(meeting.id, { speaker: 'me', startMs: 100_000, endMs: 105_000, text: 'live two', speakerId: null })
    await store.updateMeeting(meeting.id, { status: 'ready' })
    const pcm = tone(10_000)
    writeMeetingFolder(audio.root, { version: 1, meetingId: meeting.id, title: '', sampleRate: 16_000, startedAt: NOW, state: 'stopped', recordedMs: 10_000, partMs: 60_000, gaps: [{ atMs: 5_000, gapMs: 95_000 }] }, pcm)
    answers = [[{ speaker: 'A', start: 0, end: 4.5, text: 'first part' }], [{ speaker: 'B', start: 1, end: 4, text: 'after the call' }]]
    const speakers = new RoomSpeakers({ store, audio: audio.files, separator: () => ({ baseUrl, apiKey: 'sk-test' }), languageModel: () => null })
    expect(await speakers.refine(meeting.id)).toBe('done')
    expect(received.map((request) => request.file)).toEqual(['meeting-0s.wav', 'meeting-100s.wav'])
    const segments = await store.listSegments(meeting.id)
    expect(segments.map((segment) => [segment.startMs, segment.text, isGapMarker(segment.text)])).toEqual([
      [0, 'first part', false],
      [5_000, '(Recording paused for 1 min 35 s: phone call)', true],
      [101_000, 'after the call', false],
    ])
    expect(segments[1]!.speakerId).toBeNull()
  })

  it('keeps the live transcript and the recording when separation fails, and can try again', async () => {
    answers = ['fail']
    const { notetaker, capture } = setup()
    const id = await record(notetaker, capture, tone(8_000))
    await notetaker.stop()
    await notetaker.separated(id)
    const failed = (await repository.meetings.getMeetingDetail(id))!
    expect(failed.speakerStatus).toBe('failed')
    expect(failed.speakerMessage).toContain('Stand-in is overloaded')
    expect(failed.segments.map((segment) => segment.text)).toEqual(['pieza 1'])
    expect(failed.summary).toContain('agreed to fix the roof')
    expect(await audio.files.speakersPending(id)).toBe(true)

    // Tidying up at launch keeps it.
    expect(await notetaker.pruneAudio()).toBe(0)
    expect(await audio.files.recordedMs(id)).toBe(8_000)

    answers = [[{ speaker: 'A', start: 0, end: 7, text: 'una sola voz' }]]
    await notetaker.identifySpeakers(id)
    const done = (await repository.meetings.getMeetingDetail(id))!
    expect(done.speakerStatus).toBe('done')
    expect(done.segments.map((segment) => segment.text)).toEqual(['una sola voz'])
    expect(existsSync(join(audio.root, id))).toBe(false)
    await expect(notetaker.identifySpeakers(id)).rejects.toThrow('no longer on this phone')
  })

  it('lets a failed separation’s recording be deleted', async () => {
    answers = ['fail']
    const { notetaker, capture } = setup()
    const id = await record(notetaker, capture, tone(4_000))
    await notetaker.stop()
    await notetaker.separated(id)
    await notetaker.forgetRecording(id)
    expect(existsSync(join(audio.root, id))).toBe(false)
    expect((await repository.meetings.getMeeting(id))?.speakerStatus).toBe('unavailable')
  })

  it('marks a run the app closed during as failed at launch, keeping the recording', async () => {
    const store = repository.meetings
    const meeting = await store.createMeeting({ title: 'Cut short', startedAt: NOW })
    await store.addSegment(meeting.id, { speaker: 'me', startMs: 0, endMs: 1_000, text: 'hello', speakerId: null })
    await store.updateMeeting(meeting.id, { status: 'ready', speakerStatus: 'running' })
    writeMeetingFolder(audio.root, { version: 1, meetingId: meeting.id, title: '', sampleRate: 16_000, startedAt: NOW, state: 'stopped', recordedMs: 2_000, partMs: 60_000, gaps: [] }, tone(2_000))
    await audio.files.setSpeakersPending(meeting.id, true)
    const { notetaker } = setup()
    expect(await notetaker.pruneAudio()).toBe(0)
    expect(await store.getMeeting(meeting.id)).toMatchObject({ speakerStatus: 'failed', speakerMessage: expect.stringContaining('closed while') })
    // Without the mark, a finished meeting's folder goes.
    await audio.files.setSpeakersPending(meeting.id, false)
    expect(await notetaker.pruneAudio()).toBe(1)
  })

  it('says why when it cannot run, and stays quiet when it was never chosen', async () => {
    const { notetaker, capture } = setup({ separator: () => ({ unavailable: 'Speaker identification needs OpenAI as the speech-to-text service.' }) })
    const id = await record(notetaker, capture, tone(4_000))
    await notetaker.stop()
    await notetaker.separated(id)
    expect(received).toHaveLength(0)
    expect(await repository.meetings.getMeeting(id)).toMatchObject({ speakerStatus: 'unavailable', speakerMessage: expect.stringContaining('needs OpenAI') })
    expect(existsSync(join(audio.root, id))).toBe(false)

    const quiet = setup({ separator: () => ({ off: true }) })
    const other = await record(quiet.notetaker, quiet.capture, tone(4_000))
    await quiet.notetaker.stop()
    await quiet.notetaker.separated(other)
    expect((await repository.meetings.getMeeting(other))?.speakerStatus).toBeNull()
  })

  it('never holds the notes for separation; an app closed meanwhile leaves the meeting ready with a retry', async () => {
    let release: () => void = () => {}
    const slow = new Promise<void>((resolve) => (release = resolve))
    let running = false
    const { notetaker, capture } = setup({
      patch: {
        speakers: {
          available: () => true,
          isRunning: () => running,
          cancel: () => {},
          refine: async (meetingId) => {
            running = true
            await repository.meetings.updateMeeting(meetingId, { speakerStatus: 'running' })
            await slow
            running = false
            return 'done' as const
          },
        },
      },
    })
    const id = await record(notetaker, capture, tone(4_000))
    await notetaker.stop()
    expect(notetaker.getState().status).toBe('idle')
    expect(await repository.meetings.getMeeting(id)).toMatchObject({ status: 'ready', summary: expect.stringContaining('agreed to fix the roof') })
    await until(async () => (await repository.meetings.getMeeting(id))?.speakerStatus === 'running')
    expect(await audio.files.speakersPending(id)).toBe(true)
    // Tidying up while it runs leaves it alone.
    expect(await notetaker.pruneAudio()).toBe(0)
    expect(await repository.meetings.getMeeting(id)).toMatchObject({ speakerStatus: 'running' })

    // The app is killed here; the next launch has a new Notetaker.
    const next = setup()
    expect(await next.notetaker.unfinished()).toEqual([])
    expect(await next.notetaker.pruneAudio()).toBe(0)
    expect(await repository.meetings.getMeeting(id)).toMatchObject({ status: 'ready', speakerStatus: 'failed', speakerMessage: expect.stringContaining('closed while') })
    expect(await audio.files.recordedMs(id)).toBe(4_000)
    release()
    await notetaker.separated(id)
  })

  it('deletes a meeting while its voices are being told apart, with its action items', async () => {
    let cancelled: string | null = null
    let release: () => void = () => {}
    const slow = new Promise<void>((resolve) => (release = resolve))
    const { notetaker, capture } = setup({
      patch: {
        speakers: {
          available: () => true,
          isRunning: () => cancelled === null,
          cancel: (meetingId) => {
            cancelled = meetingId
            release()
          },
          refine: () => slow.then(() => 'failed' as const),
        },
      },
    })
    const id = await record(notetaker, capture, tone(4_000))
    await notetaker.stop()
    expect(await repository.meetings.listTodos({ meetingId: id })).toHaveLength(1)
    const own = await repository.meetings.saveTodo({ text: 'Buy milk' })
    expect(notetaker.isSeparating(id)).toBe(true)

    await notetaker.deleteMeeting(id)
    expect(cancelled).toBe(id)
    await notetaker.separated(id)
    expect(await repository.meetings.getMeeting(id)).toBeNull()
    expect((await repository.meetings.listTodos()).map((todo) => todo.id)).toEqual([own.id])
    expect(existsSync(join(audio.root, id))).toBe(false)
    expect(await notetaker.pruneAudio()).toBe(0)
  })
})

describe('how long a recording waits for its voices to be told apart', () => {
  const DAY = 24 * 60 * 60 * 1000

  async function failedMeeting(options: { untranscribed?: boolean } = {}): Promise<string> {
    const store = repository.meetings
    const meeting = await store.createMeeting({ title: 'Kept', startedAt: NOW })
    await store.addSegment(meeting.id, { speaker: 'me', startMs: 0, endMs: 1_000, text: 'hello', speakerId: null })
    await store.updateMeeting(meeting.id, { status: 'ready', endedAt: NOW + 60_000, speakerStatus: 'failed', speakerMessage: "Speakers couldn't be told apart: offline" })
    writeMeetingFolder(audio.root, { version: 1, meetingId: meeting.id, title: '', sampleRate: 16_000, startedAt: NOW, state: 'stopped', recordedMs: 2_000, partMs: 60_000, gaps: [] }, tone(2_000))
    await audio.files.setSpeakersPending(meeting.id, true)
    if (options.untranscribed) await audio.files.setUntranscribed(meeting.id, [{ startMs: 1_000, endMs: 2_000, error: 'offline' }])
    return meeting.id
  }

  it(`is deleted after ${SEPARATION_AUDIO_DAYS} days`, async () => {
    const id = await failedMeeting()
    const { notetaker } = setup()
    expect(await notetaker.separationAudioKeptUntil(id)).toBe(NOW + 60_000 + SEPARATION_AUDIO_DAYS * DAY)
    expect(await audio.files.audioBytes(id)).toBe(2_000 * 32)
    clock = NOW + 60_000 + SEPARATION_AUDIO_DAYS * DAY - 1
    expect(await notetaker.pruneAudio()).toBe(0)
    clock += 1
    expect(await notetaker.pruneAudio()).toBe(1)
    expect(existsSync(join(audio.root, id))).toBe(false)
    expect(await repository.meetings.getMeeting(id)).toMatchObject({ speakerStatus: 'unavailable', speakerMessage: expect.stringContaining(`kept for ${SEPARATION_AUDIO_DAYS} days`) })
  })

  it('is deleted at once when separation is switched off or no longer available', async () => {
    const id = await failedMeeting()
    expect(await setup().notetaker.pruneAudio()).toBe(0)
    const off = setup({ separator: () => ({ off: true }) })
    expect(await off.notetaker.pruneAudio()).toBe(1)
    expect(existsSync(join(audio.root, id))).toBe(false)
    expect(await repository.meetings.getMeeting(id)).toMatchObject({ speakerStatus: 'unavailable', speakerMessage: expect.stringContaining('switched off') })

    const retired = await failedMeeting()
    expect(await setup({ separator: () => ({ unavailable: 'OpenAI retired the model.' }) }).notetaker.pruneAudio()).toBe(1)
    expect(existsSync(join(audio.root, retired))).toBe(false)
  })

  it('is never deleted while part of it is still to be transcribed', async () => {
    const id = await failedMeeting({ untranscribed: true })
    clock = NOW + 30 * DAY
    const off = setup({ separator: () => ({ off: true }) })
    expect(await off.notetaker.pruneAudio()).toBe(0)
    expect(await audio.files.recordedMs(id)).toBe(2_000)
    expect(await audio.files.untranscribed(id)).toHaveLength(1)
    expect((await repository.meetings.getMeeting(id))?.speakerStatus).toBe('failed')
    await expect(off.notetaker.forgetRecording(id)).rejects.toThrow('still has to be transcribed')
  })
})

describe('when the phone separates voices', () => {
  const base = { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk', now: NOW }
  it('is on by default only with OpenAI, and follows the shutdown date', () => {
    expect(separationSetting(null, true)).toBe(true)
    expect(separationSetting(null, false)).toBe(false)
    expect(separationSetting(false, true)).toBe(false)
    expect(phoneSeparator({ ...base, setting: null, openAI: true })).toEqual({ baseUrl: base.baseUrl, apiKey: 'sk', fetch: undefined })
    expect(phoneSeparator({ ...base, setting: null, openAI: false })).toEqual({ off: true })
    expect(phoneSeparator({ ...base, setting: false, openAI: true })).toEqual({ off: true })
    expect(phoneSeparator({ ...base, setting: true, openAI: false })).toEqual({ unavailable: expect.stringContaining('needs OpenAI') })
    expect(phoneSeparator({ ...base, setting: null, openAI: true, apiKey: null })).toEqual({ unavailable: expect.stringContaining('OpenAI API key') })
    const retired = phoneSeparator({ ...base, setting: true, openAI: true, now: DIARIZE_SHUTDOWN_AT })
    expect(retired).toEqual({ unavailable: expect.stringContaining('retired the model') })
    expect(JSON.stringify(retired)).not.toContain('Me and Others')
  })
})

describe('live translation in the Notetaker', () => {
  it('translates finished lines while recording, and stores them for the meeting', async () => {
    const { notetaker, capture } = setup({ separator: () => ({ off: true }) })
    const meeting = await notetaker.start()
    expect(() => notetaker.setTranslation('xx')).toThrow('Unknown language')
    notetaker.setTranslation('en')
    expect(notetaker.getState().translateTo).toBe('en')
    capture.audio(join16(tone(19_500), silence(1_000), tone(9_000)))
    await until(() => notetaker.getState().segments.some((segment) => segment.translation))
    const live = notetaker.getState().segments[0]!
    expect(live).toMatchObject({ text: 'pieza 1', translation: 'EN pieza 1', translationLanguage: 'en', sourceLanguage: 'es' })
    await notetaker.stop()

    const segments = await repository.meetings.listSegments(meeting.id)
    expect(segments.map((segment) => [segment.text, segment.translation])).toEqual([
      ['pieza 1', 'EN pieza 1'],
      ['pieza 2', 'EN pieza 2'],
    ])
    expect(notetaker.getState()).toMatchObject({ translateTo: null, awaiting: new Set() })
  })

  it('pauses itself after repeated failures and resumes when a language is picked again', async () => {
    const notesModel = model({ fail: true })
    const { notetaker, capture } = setup({ separator: () => ({ off: true }), model: notesModel })
    await notetaker.start()
    notetaker.setTranslation('en')
    // Three pieces, each its own failed call (and retry).
    for (let index = 0; index < 3; index++) {
      capture.audio(join16(tone(19_500), silence(1_500)))
      await until(() => notesModel.prompts.filter((prompt) => prompt.system.includes('You translate')).length >= (index + 1) * 2)
    }
    await until(() => notetaker.getState().translationPaused !== null)
    expect(notetaker.getState().translationPaused).toContain('model offline')
    expect(notetaker.getState().awaiting.size).toBe(0)
    notetaker.setTranslation('en')
    expect(notetaker.getState().translationPaused).toBeNull()
    await notetaker.stop()
  })

  it('needs the cleanup model', async () => {
    const { notetaker } = setup({ separator: () => ({ off: true }), patch: { languageModel: () => null } })
    await notetaker.start()
    expect(() => notetaker.setTranslation('fr')).toThrow('cleanup model')
    notetaker.setTranslation(null)
    await notetaker.stop()
    expect(() => notetaker.setTranslation('fr')).toThrow('being recorded')
  })

  it('translates the separated lines that replace translated ones', async () => {
    answers = [[{ speaker: 'A', start: 0, end: 7, text: 'hola de nuevo' }]]
    const { notetaker, capture } = setup()
    notetaker.subscribe(() => {})
    const meeting = await notetaker.start()
    notetaker.setTranslation('en')
    const pcm = tone(8_000)
    capture.audio(pcm)
    writeMeetingFolder(audio.root, { version: 1, meetingId: meeting.id, title: '', sampleRate: 16_000, startedAt: NOW, state: 'stopped', recordedMs: 8_000, partMs: 60_000, gaps: [] }, pcm)
    await notetaker.stop()
    await notetaker.separated(meeting.id)
    const segments = await repository.meetings.listSegments(meeting.id)
    expect(segments.map((segment) => [segment.text, segment.translation, segment.translationLanguage])).toEqual([['hola de nuevo', 'EN hola de nuevo', 'en']])
  })
})
