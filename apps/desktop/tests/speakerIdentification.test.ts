import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { encodeWav } from '@undertone/core/audio'
import { defaultSettings, mergeSettings } from '@undertone/core/defaults'
import { DIARIZE_SHUTDOWN_AT, SPEAKER_WATCH_RULES, type SpeakerWatchRule } from '@undertone/core/speakers'
import type { LanguageModel } from '@undertone/core/providers'
import type { DeepPartial, MeetingSegment, Settings } from '@undertone/core/types'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { MeetingAudioStore } from '../src/main/meetings/audioStore'
import { MeetingRecorder } from '../src/main/meetings/recorder'
import { LiveSpeakerNames, type SpeakerWatchHelper } from '../src/main/meetings/speakers/liveNames'
import { OpenAISeparator } from '../src/main/meetings/speakers/openaiSeparator'
import { SpeakerRefiner, userNamedVoices, type SpeakerRefinerDeps } from '../src/main/meetings/speakers/refine'
import { refreshNotesNames, speakerClip } from '../src/main/meetings/speakers/service'
import { VoiceStore, readWav } from '../src/main/meetings/speakers/voices'
import { ProviderResolver } from '../src/main/providers/resolver'
import { Database } from '../src/main/store/database'
import { createNotesServer } from '../src/mcp/tools'

// A stand-in for OpenAI's speaker-labelling transcription endpoint.

interface Captured {
  url: string
  headers: IncomingMessage['headers']
  body: Buffer
}

let server: Server
let baseUrl: string
let requests: Captured[] = []
let respond: (request: Captured, res: ServerResponse) => void

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const captured = { url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks) }
      requests.push(captured)
      respond(captured, res)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})

/** Known speaker names sent with a request. */
const knownNames = (request: Captured): string[] =>
  [...request.body.toString('latin1').matchAll(/name="known_speaker_names\[\]"\r\n\r\n([^\r]*)\r\n/g)].map((match) => match[1]!)

/** Streams segments back as server-sent events, as the real endpoint does with `stream=true`. */
function streamSegments(segments: { speaker: string; start: number; end: number; text: string }[]) {
  return (_request: Captured, res: ServerResponse): void => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const [index, segment] of segments.entries()) {
      res.write(`event: transcript.text.segment\ndata: ${JSON.stringify({ type: 'transcript.text.segment', id: `seg_${index}`, ...segment })}\n\n`)
    }
    res.end(`data: ${JSON.stringify({ type: 'transcript.text.done', text: '' })}\n\n`)
  }
}

let dir: string
let db: Database
let audio: MeetingAudioStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vocalis-speaker-id-'))
  db = new Database(':memory:')
  audio = new MeetingAudioStore(join(dir, 'meetings'))
  requests = []
  respond = (_request, res) => res.writeHead(500).end()
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A finished meeting with live lines from both sides and the other side's audio kept. */
async function recordedMeeting(options: { parts?: number; spool?: boolean; translated?: string | null } = {}) {
  const meeting = db.createMeeting({ title: 'Design sync', startedAt: Date.UTC(2026, 10, 3, 15), participants: ['Priya Patel', 'Sam Okoro'] })
  db.updateMeeting(meeting.id, { status: 'processing', endedAt: meeting.startedAt + 60_000 })
  db.addSegment(meeting.id, { speaker: 'me', startMs: 0, endMs: 3000, text: 'Thanks for joining, Priya.' })
  const live = [
    db.addSegment(meeting.id, { speaker: 'others', startMs: 3500, endMs: 9000, text: 'happy to be hear lets start' }),
    db.addSegment(meeting.id, { speaker: 'others', startMs: 9500, endMs: 14000, text: 'i have the numbers' }),
  ]
  if (options.translated) {
    for (const segment of live) {
      db.setSegmentTranslation(segment.id, { translation: `[${options.translated}] ${segment.text}`, translationLanguage: options.translated, sourceLanguage: 'en' })
    }
  }
  for (let part = 0; part < (options.parts ?? 1); part++) audio.appendCompressed(meeting.id, 'others', part, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, part]))
  // 15 s of raw audio for the other side.
  if (options.spool ?? true) audio.appendPcm(meeting.id, 'others', new Int16Array(16_000 * 15).fill(800))
  await audio.finish(meeting.id)
  return meeting
}

const SEPARATED = [
  { speaker: 'A', start: 3.5, end: 9, text: 'Happy to be here, let us start.' },
  { speaker: 'B', start: 9.5, end: 14, text: 'I have the numbers.' },
]

function refinerFor(overrides: Partial<SpeakerRefinerDeps> & { settings?: DeepPartial<Settings>; reply?: string | Error } = {}) {
  const settings = mergeSettings(defaultSettings('linux'), overrides.settings ?? {})
  const prompts: string[] = []
  const translated: { language: string; ids: number[] }[] = []
  const model: LanguageModel = {
    label: 'stand-in',
    complete: async (prompt) => {
      prompts.push(prompt.user)
      if (overrides.reply instanceof Error) throw overrides.reply
      return overrides.reply ?? '{"speakers":[]}'
    },
    chat: async () => '',
  }
  const changed: string[] = []
  const refiner = new SpeakerRefiner({
    db,
    audio,
    separator: () => ({ separator: new OpenAISeparator({ baseUrl, apiKey: 'sk-test' }) }),
    suggestNames: () => settings.speakers.suggestNames,
    languageModel: () => model,
    references: () => [],
    translate: async (_meetingId, language, segments) => {
      translated.push({ language, ids: segments.map((segment) => segment.id) })
    },
    onChanged: (id) => changed.push(id),
    ...overrides,
  })
  return { refiner, prompts, translated, changed }
}

describe('the refine step', () => {
  it('replaces the other side with separated voices, names them, and deletes the raw spool', async () => {
    const meeting = await recordedMeeting({ translated: 'fr' })
    // The meeting app showed "Sam Okoro" talking during the second voice's line.
    for (let at = 9500; at <= 14_000; at += 500) db.addObservation(meeting.id, { atMs: at, speaking: ['Sam Okoro'], self: 'Me Myself' })
    respond = streamSegments(SEPARATED)
    const t = refinerFor({ reply: '{"speakers":[{"label":"Speaker 1","name":"Priya Patel","evidence":"Me: Thanks for joining, Priya."}]}' })

    expect(await t.refiner.refine(meeting.id)).toBe('done')

    const detail = db.getMeetingDetail(meeting.id)!
    expect(detail.speakerStatus).toBe('done')
    expect(detail.speakerMessage).toBeNull()
    expect(detail.segments.map((segment) => [segment.speaker, segment.text])).toEqual([
      ['me', 'Thanks for joining, Priya.'],
      ['others', 'Happy to be here, let us start.'],
      ['others', 'I have the numbers.'],
    ])
    const speakers = detail.speakers!
    // A suggestion stays a label until confirmed, so it adds no one to People; a live name links a person.
    expect(speakers.map((speaker) => [speaker.label, speaker.displayName, speaker.nameSource, !!speaker.personId])).toEqual([
      ['Priya Patel', 'Priya Patel', 'suggested', false],
      ['Speaker 2', 'Sam Okoro', 'live', true],
    ])
    expect(db.listPeople().map((person) => person.name)).not.toContain('Priya Patel')
    const confirmed = db.confirmSpeaker(speakers[0]!.id)
    expect(confirmed).toMatchObject({ displayName: 'Priya Patel', nameSource: 'user', label: 'Speaker 3' })
    expect(db.listPeople().find((person) => person.id === confirmed.personId)?.name).toBe('Priya Patel')
    // The suggestion went to the cleanup model with the transcript and the invite.
    expect(t.prompts[0]).toContain('Voices to name: Speaker 1')
    expect(t.prompts[0]).toContain('Attendees: Priya Patel, Sam Okoro')
    expect(t.prompts[0]).toContain('[00:03] Speaker 1: Happy to be here, let us start.')
    expect(t.prompts[0]).toContain('[00:09] Sam Okoro: I have the numbers.')
    // Replaced lines were translated live, so the new ones are translated into the same language.
    expect(t.translated).toEqual([{ language: 'fr', ids: detail.segments.filter((segment) => segment.speaker === 'others').map((segment) => segment.id) }])
    expect(audio.hasSpool(meeting.id, 'others')).toBe(false)
    expect(audio.parts(meeting.id, 'others')).toHaveLength(1)
    // Names are searchable, and the request was the speaker-labelling model, streamed.
    expect(db.listMeetings({ search: 'Okoro' }).map((found) => found.id)).toEqual([meeting.id])
    expect(requests[0]!.body.toString('latin1')).toContain('gpt-4o-transcribe-diarize')
    expect(requests[0]!.body.toString('latin1')).toContain('name="stream"\r\n\r\ntrue')
  })

  it('keeps the live transcript when separation fails, and succeeds on retry', async () => {
    const meeting = await recordedMeeting()
    respond = (_request, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'overloaded' } }))
    }
    const t = refinerFor()
    expect(await t.refiner.refine(meeting.id)).toBe('failed')
    let detail = db.getMeetingDetail(meeting.id)!
    expect(detail.speakerStatus).toBe('failed')
    expect(detail.speakerMessage).toMatch(/^Speakers couldn't be identified: The speaker service is having trouble \(500\)/)
    expect(detail.segments.filter((segment) => segment.speaker === 'others').map((segment) => segment.text)).toEqual(['happy to be hear lets start', 'i have the numbers'])
    // The spool stays, so a retry can still cut reference clips.
    expect(audio.hasSpool(meeting.id, 'others')).toBe(true)
    expect(t.refiner.canRetry(meeting.id)).toEqual({ ok: true })

    respond = streamSegments(SEPARATED)
    expect(await t.refiner.refine(meeting.id)).toBe('done')
    detail = db.getMeetingDetail(meeting.id)!
    expect(detail.speakerStatus).toBe('done')
    expect(detail.speakers!.map((speaker) => speaker.displayName)).toEqual(['Speaker 1', 'Speaker 2'])
  })

  it('has no overall time limit: slow parts all finish', async () => {
    const meeting = await recordedMeeting({ parts: 3 })
    respond = (request, res) => {
      const index = requests.length - 1
      // Each part answers slowly; together they would have outlasted a whole-run limit.
      setTimeout(() => streamSegments([{ speaker: index === 0 ? 'A' : 'Voice 1', start: 1, end: 4, text: `Part ${index + 1}.` }])(request, res), 300)
    }
    const t = refinerFor({ settings: { speakers: { suggestNames: false } } })
    expect(await t.refiner.refine(meeting.id)).toBe('done')
    expect(requests).toHaveLength(3)
    expect(db.listSegments(meeting.id).filter((segment) => segment.speaker === 'others').map((segment) => segment.text)).toEqual(
      expect.arrayContaining(['Part 1.', 'Part 2.', 'Part 3.']),
    )
  })

  it('stops when cancelled, e.g. because the meeting was deleted', async () => {
    const meeting = await recordedMeeting()
    respond = () => {
      // Never answers.
    }
    const t = refinerFor()
    const run = t.refiner.refine(meeting.id)
    await new Promise((resolve) => setTimeout(resolve, 100))
    t.refiner.cancel(meeting.id)
    expect(await run).toBe('failed')
    expect(db.getMeeting(meeting.id)?.speakerMessage).toBe("Speakers couldn't be identified: it was stopped.")
    expect(db.listSegments(meeting.id)).toHaveLength(3)
  })

  it('passes reference clips cut from the spool to later parts', async () => {
    const meeting = await recordedMeeting({ parts: 2 })
    respond = (request, res) => {
      const second = requests.length > 1
      streamSegments(second ? [{ speaker: 'Voice 1', start: 0, end: 4, text: 'Second half.' }] : SEPARATED)(request, res)
    }
    const t = refinerFor({ settings: { speakers: { suggestNames: false } } })
    expect(await t.refiner.refine(meeting.id)).toBe('done')
    expect(knownNames(requests[0]!)).toEqual([])
    expect(knownNames(requests[1]!)).toEqual(['Voice 1', 'Voice 2'])
    expect(requests[1]!.body.toString('latin1')).toContain('data:audio/wav;base64,')
    const detail = db.getMeetingDetail(meeting.id)!
    const last = detail.segments.at(-1)!
    // Parts are 20 minutes long.
    expect(last).toMatchObject({ text: 'Second half.', startMs: 20 * 60_000 })
    expect(detail.speakers!.find((speaker) => speaker.id === last.speakerId)?.label).toBe('Speaker 1')
  })

  it('says clearly when there is no audio to work from', async () => {
    const meeting = await recordedMeeting()
    await audio.remove(meeting.id)
    const t = refinerFor()
    expect(await t.refiner.refine(meeting.id)).toBe('unavailable')
    expect(db.getMeeting(meeting.id)).toMatchObject({
      speakerStatus: 'unavailable',
      speakerMessage: "The other side's audio was not kept, so speakers couldn't be identified.",
    })
    expect(t.refiner.canRetry(meeting.id)).toEqual({
      ok: false,
      message: "The other side's audio is no longer kept for this meeting, so speakers can't be identified again.",
    })
    expect(requests).toHaveLength(0)

    // Nor is there anything to listen to.
    db.replaceOthersTranscript(meeting.id, { voices: [{ key: 'v1', label: 'Speaker 1', personId: null, nameSource: null }], segments: [{ voice: 'v1', startMs: 0, endMs: 3000, text: 'hi' }] })
    const speaker = db.listSpeakers(meeting.id)[0]!
    expect(speakerClip(db, audio, speaker.id)).toEqual({ kind: 'none', message: "This meeting's audio is no longer kept, so there is nothing to play." })
  })

  it('reports separation as unavailable after the model is shut down, and does nothing when off', async () => {
    const meeting = await recordedMeeting()
    let settings = mergeSettings(defaultSettings('linux'), { transcription: { provider: 'openai', baseUrl } })
    const resolver = new ProviderResolver(() => settings, { get: () => 'sk-test' } as never, {})
    expect('separator' in resolver.separator(DIARIZE_SHUTDOWN_AT - 1)).toBe(true)
    const after = resolver.separator(DIARIZE_SHUTDOWN_AT)
    expect(after).toEqual({ unavailable: expect.stringContaining('OpenAI retired the model it used on 26 Feb 2027') })

    const t = refinerFor({ separator: () => resolver.separator(DIARIZE_SHUTDOWN_AT + 1) })
    expect(await t.refiner.refine(meeting.id)).toBe('unavailable')
    expect(db.getMeeting(meeting.id)?.speakerStatus).toBe('unavailable')
    expect(requests).toHaveLength(0)

    settings = mergeSettings(settings, { speakers: { separate: 'off' } })
    expect(resolver.separator(Date.UTC(2026, 11, 2))).toEqual({ off: true })
    settings = mergeSettings(settings, { speakers: { separate: 'openai' }, transcription: { provider: 'groq' } })
    expect(resolver.separator(Date.UTC(2026, 11, 2))).toEqual({ unavailable: 'Speaker identification needs OpenAI as the speech-to-text service.' })
  })

  it('runs before the notes when a recording stops, and the notes use the names', async () => {
    const order: string[] = []
    const prompts: string[] = []
    const recorder = new MeetingRecorder({
      db,
      send: () => true,
      settings: () => defaultSettings('linux'),
      transcribe: async () => ({ text: 'unused', language: 'en' }),
      languageModel: () => ({
        label: 'stand-in',
        complete: async (prompt) => {
          order.push('notes')
          prompts.push(prompt.user)
          return '<title>Sync</title><notes>Speaker 1 has the numbers.</notes><action_items>- Speaker 1: share the numbers</action_items>'
        },
        chat: async () => '',
      }),
      vocabulary: () => [],
      currentEvent: () => null,
      findEvent: () => null,
      onState: (state) => state.step && order.push(`step:${state.step}`),
      onSegment: () => {},
      onChanged: () => {},
      onTodosChanged: () => {},
      speakers: {
        refine: async (id) => {
          order.push('refine')
          db.replaceOthersTranscript(id, {
            voices: [{ key: 'v1', label: 'Speaker 1', personId: null, nameSource: null }],
            segments: [{ voice: 'v1', startMs: 100, endMs: 900, text: 'I have the numbers.' }],
          })
        },
      },
    })
    const starting = recorder.start({ title: 'Sync' })
    const id = db.listMeetings()[0]!.id
    recorder.handleEvent({ type: 'started', meetingId: id, systemAudio: true, warning: null })
    await starting
    const stopping = recorder.stop()
    recorder.handleEvent({ type: 'stopped', meetingId: id })
    await stopping
    expect(order).toEqual(['step:transcript', 'step:speakers', 'refine', 'step:notes', 'notes'])
    expect(prompts[0]).toContain('[00:00] Speaker 1: I have the numbers.')
    expect(prompts[0]).toContain('Speakers named in the transcript: Speaker 1')
    // The names the notes were written with are kept, for refreshing them after a rename.
    const meeting = db.getMeeting(id)!
    const speaker = db.listSpeakers(id)[0]!
    expect(meeting.notesNames).toEqual({ [speaker.id]: 'Speaker 1' })

    db.nameSpeaker(speaker.id, { name: 'Priya Patel' })
    expect(refreshNotesNames(db, id)).toBe(true)
    expect(db.getMeeting(id)!.summary).toBe('Priya Patel has the numbers.')
    expect(db.listTodos({ meetingId: id }).map((todo) => todo.owner)).toEqual(['Priya Patel'])
    expect(refreshNotesNames(db, id)).toBe(false)
  })
})

describe('what the separated transcript replaces', () => {
  const MIN = 60_000
  /** A 50-minute meeting with live lines in each 20-minute part, and its parts 0 and 2 kept. */
  async function longMeeting(part1: 'missing' | 'empty') {
    const meeting = db.createMeeting({ title: 'Long', startedAt: Date.UTC(2026, 10, 3, 15) })
    db.updateMeeting(meeting.id, { status: 'processing', endedAt: meeting.startedAt + 50 * MIN })
    db.addSegment(meeting.id, { speaker: 'others', startMs: 3500, endMs: 9000, text: 'live in part one' })
    db.addSegment(meeting.id, { speaker: 'others', startMs: 25 * MIN, endMs: 25 * MIN + 4000, text: 'live in part two' })
    db.addSegment(meeting.id, { speaker: 'others', startMs: 41 * MIN, endMs: 41 * MIN + 4000, text: 'live in part three' })
    audio.appendCompressed(meeting.id, 'others', 0, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0]))
    audio.appendCompressed(meeting.id, 'others', 2, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 2]))
    audio.appendPcm(meeting.id, 'others', new Int16Array(16_000 * 15).fill(800))
    await audio.finish(meeting.id)
    if (part1 === 'empty') writeFileSync(join(audio.folder(meeting.id), 'others-1.webm'), new Uint8Array(0))
    return meeting
  }

  it.each(['missing', 'empty'] as const)('keeps the live lines of a part whose file is %s', async (part1) => {
    const meeting = await longMeeting(part1)
    respond = (request, res) => {
      const first = requests.length === 1
      streamSegments(first ? [{ speaker: 'A', start: 3.5, end: 9, text: 'Separated one.' }] : [{ speaker: 'Voice 1', start: 60, end: 64, text: 'Separated three.' }])(request, res)
    }
    const t = refinerFor({ settings: { speakers: { suggestNames: false } } })
    expect(await t.refiner.refine(meeting.id)).toBe('done')
    expect(requests).toHaveLength(2)
    const others = db.listSegments(meeting.id).filter((segment) => segment.speaker === 'others')
    expect(others.map((segment) => [segment.startMs, segment.text])).toEqual([
      [3500, 'Separated one.'],
      [25 * MIN, 'live in part two'],
      [41 * MIN, 'Separated three.'],
    ])
    // The kept live line has no voice; the separated ones have theirs.
    expect(others[1]!.speakerId).toBeNull()
    expect(db.listSpeakers(meeting.id).map((speaker) => speaker.label)).toEqual(['Speaker 1'])
  })

  it('keeps live lines no separated line overlaps (speech the model left out)', async () => {
    const meeting = await recordedMeeting()
    const sam = db.savePerson({ name: 'Sam Okoro' })
    const named = db.addSpeaker(meeting.id, { channel: 'others', label: 'Sam Okoro', personId: sam.id, nameSource: 'live' })
    const unnamed = db.addSpeaker(meeting.id, { channel: 'others', label: 'Speaker 1' })
    const dropped = db.addSegment(meeting.id, { speaker: 'others', startMs: 20_000, endMs: 24_000, text: 'and one more thing', speakerId: named.id })
    const droppedToo = db.addSegment(meeting.id, { speaker: 'others', startMs: 30_000, endMs: 32_000, text: 'bye', speakerId: unnamed.id })
    respond = streamSegments(SEPARATED)
    const t = refinerFor({ settings: { speakers: { suggestNames: false } } })
    expect(await t.refiner.refine(meeting.id)).toBe('done')
    const others = db.listSegments(meeting.id).filter((segment) => segment.speaker === 'others')
    expect(others.map((segment) => segment.text)).toEqual(['Happy to be here, let us start.', 'I have the numbers.', 'and one more thing', 'bye'])
    // A kept line keeps a named voice; an unnamed one is let go, so labels don't clash.
    const speakers = db.listSpeakers(meeting.id)
    expect(others.find((segment) => segment.id === dropped.id)?.speakerId).toBe(named.id)
    expect(others.find((segment) => segment.id === droppedToo.id)?.speakerId).toBeNull()
    expect(speakers.map((speaker) => speaker.displayName)).toEqual(['Sam Okoro', 'Speaker 1', 'Speaker 2'])
    expect(speakers.some((speaker) => speaker.id === unnamed.id)).toBe(false)
  })

  it('sends a part longer than the service takes as pieces of the raw audio, or leaves it out without it', async () => {
    // A meeting from before parts were 20 minutes long: one 25-minute part, no parts.json.
    const meeting = db.createMeeting({ title: 'Old', startedAt: Date.UTC(2026, 10, 3, 15) })
    db.updateMeeting(meeting.id, { status: 'processing', endedAt: meeting.startedAt + 25 * MIN })
    db.addSegment(meeting.id, { speaker: 'others', startMs: 1000, endMs: 3000, text: 'live early' })
    db.addSegment(meeting.id, { speaker: 'others', startMs: 21 * MIN, endMs: 21 * MIN + 2000, text: 'live late' })
    const folder = audio.folder(meeting.id)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'others-0.webm'), new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]))
    // 25 minutes of raw audio, as a sparse file.
    const fd = openSync(join(folder, 'others.pcm'), 'w')
    ftruncateSync(fd, 25 * 60 * 16_000 * 2)
    closeSync(fd)

    const uploads: string[] = []
    respond = (request, res) => {
      // The audio comes after the form fields (and any reference clips).
      const at = request.body.indexOf('filename="')
      uploads.push(/filename="([^"]+)"\r\nContent-Type: ([^\r]+)/.exec(request.body.subarray(at, at + 200).toString('latin1'))?.slice(1).join(' ') ?? '?')
      streamSegments([{ speaker: requests.length === 1 ? 'A' : 'Voice 1', start: 60, end: 64, text: `Piece ${requests.length}.` }])(request, res)
    }
    const t = refinerFor({ settings: { speakers: { suggestNames: false } } })
    expect(await t.refiner.refine(meeting.id)).toBe('done')
    expect(uploads).toEqual(['others-0-0s.wav audio/wav', 'others-0-600s.wav audio/wav', 'others-0-1200s.wav audio/wav'])
    expect(db.listSegments(meeting.id).map((segment) => [segment.startMs, segment.text])).toEqual([
      [1000, 'live early'],
      [60_000, 'Piece 1.'],
      [11 * MIN, 'Piece 2.'],
      [21 * MIN, 'Piece 3.'],
    ])

    // Once the raw audio is gone, such a part can't be sent, and the live lines stay.
    const again = db.createMeeting({ title: 'Old, no spool', startedAt: Date.UTC(2026, 10, 4, 15) })
    db.updateMeeting(again.id, { status: 'processing', endedAt: again.startedAt + 25 * MIN })
    db.addSegment(again.id, { speaker: 'others', startMs: 1000, endMs: 3000, text: 'live early' })
    mkdirSync(audio.folder(again.id), { recursive: true })
    writeFileSync(join(audio.folder(again.id), 'others-0.webm'), new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]))
    requests = []
    expect(await t.refiner.refine(again.id)).toBe('unavailable')
    expect(requests).toHaveLength(0)
    expect(db.getMeeting(again.id)?.speakerMessage).toMatch(/too long to send in one piece/)
    expect(db.listSegments(again.id).map((segment) => segment.text)).toEqual(['live early'])
  })
})

describe('the notes and a slow separation', () => {
  it('writes the notes after the wait while separation carries on, then shows the voices as new', async () => {
    const order: string[] = []
    let finish!: () => void
    const recorder = new MeetingRecorder({
      db,
      send: () => true,
      settings: () => defaultSettings('linux'),
      transcribe: async () => ({ text: 'unused', language: 'en' }),
      languageModel: () => ({
        label: 'stand-in',
        complete: async () => {
          order.push('notes')
          return '<title>Sync</title><notes>Someone has the numbers.</notes><action_items></action_items>'
        },
        chat: async () => '',
      }),
      vocabulary: () => [],
      currentEvent: () => null,
      findEvent: () => null,
      onState: () => {},
      onSegment: () => {},
      onChanged: () => {},
      onTodosChanged: () => {},
      speakerWaitMs: 100,
      speakers: {
        refine: (id) =>
          new Promise<void>((resolve) => {
            finish = () => {
              db.replaceOthersTranscript(id, {
                voices: [{ key: 'v1', label: 'Speaker 1', personId: null, nameSource: null }],
                segments: [{ voice: 'v1', startMs: 100, endMs: 900, text: 'I have the numbers.' }],
              })
              order.push('separated')
              resolve()
            }
          }),
      },
    })
    const starting = recorder.start({ title: 'Sync' })
    const id = db.listMeetings()[0]!.id
    recorder.handleEvent({ type: 'started', meetingId: id, systemAudio: true, warning: null })
    await starting
    db.addSegment(id, { speaker: 'others', startMs: 100, endMs: 900, text: 'i have the numbers' })
    const stopping = recorder.stop()
    recorder.handleEvent({ type: 'stopped', meetingId: id })
    await stopping
    // The notes did not wait for separation to finish.
    expect(order).toEqual(['notes'])
    expect(db.getMeeting(id)).toMatchObject({ status: 'ready', summary: 'Someone has the numbers.' })
    finish()
    expect(order).toEqual(['notes', 'separated'])
    // The new voice is one the notes never knew: the meeting offers to write them again.
    const meeting = db.getMeeting(id)!
    const voice = db.listSpeakers(id).find((speaker) => speaker.channel === 'others')!
    expect(meeting.notesNames).not.toBeNull()
    expect(voice.id in meeting.notesNames!).toBe(false)
  })
})

describe('identifying speakers again', () => {
  it('lists the names the user gave, which a retry would replace', async () => {
    const meeting = await recordedMeeting()
    respond = (_request, res) => res.writeHead(500).end()
    const t = refinerFor()
    expect(await t.refiner.refine(meeting.id)).toBe('failed')
    // After the failed run the user names the live voices by hand.
    const lines = db.listSegments(meeting.id).filter((segment) => segment.speaker === 'others')
    db.assignSegment(lines[0]!.id, { name: 'Priya Patel' })
    db.assignSegment(lines[1]!.id, { name: 'Sam Okoro' })
    const suggested = db.addSpeaker(meeting.id, { channel: 'others', label: 'Lin', nameSource: 'suggested' })
    expect(userNamedVoices(db.listSpeakers(meeting.id))).toEqual(['Priya Patel', 'Sam Okoro'])
    expect(suggested.displayName).toBe('Lin')

    // Retrying (after the warning) replaces them: that is why the page asks first.
    respond = streamSegments(SEPARATED)
    expect(await t.refiner.refine(meeting.id)).toBe('done')
    expect(userNamedVoices(db.listSpeakers(meeting.id))).toEqual([])
  })
})

describe('correcting speakers in the database', () => {
  async function separated() {
    const meeting = db.createMeeting({ title: 'Review', startedAt: 1 })
    db.addSegment(meeting.id, { speaker: 'me', startMs: 2500, endMs: 2900, text: 'mm-hm' })
    const { segments } = db.replaceOthersTranscript(meeting.id, {
      voices: [
        { key: 'v1', label: 'Speaker 1', personId: null, nameSource: null },
        { key: 'v2', label: 'Speaker 2', personId: null, nameSource: null },
      ],
      segments: [
        { voice: 'v1', startMs: 0, endMs: 1000, text: 'one' },
        { voice: 'v1', startMs: 1000, endMs: 2000, text: 'two' },
        { voice: 'v1', startMs: 3000, endMs: 4000, text: 'three' },
        { voice: 'v2', startMs: 5000, endMs: 6000, text: 'four' },
        { voice: 'v1', startMs: 7000, endMs: 8000, text: 'five' },
      ],
    })
    const [s1, s2] = db.listSpeakers(meeting.id)
    return { meeting, segments, s1: s1!, s2: s2! }
  }
  const owners = (meetingId: string): string[] => {
    const detail = db.getMeetingDetail(meetingId)!
    return detail.segments.filter((segment) => segment.speaker === 'others').map((segment) => detail.speakers!.find((speaker) => speaker.id === segment.speakerId)?.displayName ?? '?')
  }

  it('renames a voice for all its lines, from a person or a new name, and back to its label', async () => {
    const { meeting, s1 } = await separated()
    const priya = db.savePerson({ name: 'Priya Patel', email: 'priya@example.com' })
    expect(db.nameSpeaker(s1.id, { personId: priya.id })).toMatchObject({ displayName: 'Priya Patel', nameSource: 'user' })
    expect(owners(meeting.id)).toEqual(['Priya Patel', 'Priya Patel', 'Priya Patel', 'Speaker 2', 'Priya Patel'])
    expect(db.listMeetings({ search: 'Priya' })).toHaveLength(1)
    db.nameSpeaker(s1.id, { name: 'Dana' })
    expect(db.listPeople().map((person) => person.name)).toContain('Dana')
    expect(db.nameSpeaker(s1.id, null)).toMatchObject({ displayName: 'Speaker 1', personId: null, nameSource: null })
  })

  it('confirms a suggested name', async () => {
    const { s1 } = await separated()
    db.nameSpeaker(s1.id, { name: 'Priya' }, 'suggested')
    expect(db.confirmSpeaker(s1.id)).toMatchObject({ displayName: 'Priya', nameSource: 'user' })
  })

  it('keeps a suggestion as a label until it is confirmed, renamed or dropped', async () => {
    const meeting = db.createMeeting({ title: 'Suggested', startedAt: 1 })
    db.replaceOthersTranscript(meeting.id, {
      voices: [
        { key: 'v1', label: 'Priya Patel', personId: null, nameSource: 'suggested' },
        { key: 'v2', label: 'Sam', personId: null, nameSource: 'suggested' },
        { key: 'v3', label: 'Lin', personId: null, nameSource: 'suggested' },
        { key: 'v4', label: 'Speaker 4', personId: null, nameSource: null },
      ],
      segments: ['v1', 'v2', 'v3', 'v4'].map((voice, index) => ({ voice, startMs: index * 1000, endMs: index * 1000 + 900, text: voice })),
    })
    const [priya, sam, lin, plain] = db.listSpeakers(meeting.id)
    expect(priya).toMatchObject({ displayName: 'Priya Patel', personId: null, nameSource: 'suggested' })
    expect(db.listPeople()).toEqual([])
    // Naming it someone else: the suggestion goes, and unlinking shows a number.
    expect(db.nameSpeaker(sam!.id, { name: 'Samira' })).toMatchObject({ displayName: 'Samira', label: 'Speaker 5', nameSource: 'user' })
    expect(db.nameSpeaker(sam!.id, null)).toMatchObject({ displayName: 'Speaker 5', nameSource: null })
    // Dropping a suggestion.
    expect(db.nameSpeaker(lin!.id, null)).toMatchObject({ displayName: 'Speaker 6', personId: null, nameSource: null })
    // Merging a suggested voice into an unnamed one keeps the suggestion.
    expect(db.mergeSpeakers(priya!.id, plain!.id)).toMatchObject({ displayName: 'Priya Patel', nameSource: 'suggested', personId: null })
    expect(db.listPeople().map((person) => person.name)).toEqual(['Samira'])
  })

  it('merges two voices that are one person', async () => {
    const { meeting, s1, s2 } = await separated()
    db.nameSpeaker(s2.id, { name: 'Sam' })
    const merged = db.mergeSpeakers(s2.id, s1.id)
    // The name only the merged-away voice had is kept.
    expect(merged).toMatchObject({ id: s1.id, displayName: 'Sam' })
    expect(db.listSpeakers(meeting.id).map((speaker) => speaker.id)).toEqual([s1.id])
    expect(owners(meeting.id)).toEqual(['Sam', 'Sam', 'Sam', 'Sam', 'Sam'])
    expect(() => db.mergeSpeakers(s1.id, s1.id)).toThrow()
  })

  it('splits a voice from a line to the end of its run', async () => {
    const { meeting, segments } = await separated()
    const split = db.splitSpeaker(segments[1]!.id)
    expect(split.label).toBe('Speaker 3')
    // "two" and "three" (the user's own line in between does not end the run); "five" stays.
    expect(owners(meeting.id)).toEqual(['Speaker 1', 'Speaker 3', 'Speaker 3', 'Speaker 2', 'Speaker 1'])
  })

  it('changes only one line, reusing or creating a voice, and drops voices left empty', async () => {
    const { meeting, segments, s1, s2 } = await separated()
    db.assignSegment(segments[3]!.id, { speakerId: s1.id })
    // Speaker 2 had only that line, so it is gone.
    expect(db.listSpeakers(meeting.id).map((speaker) => speaker.id)).toEqual([s1.id])
    expect(db.getSpeaker(s2.id)).toBeNull()
    const ada = db.assignSegment(segments[0]!.id, { name: 'Ada' })
    expect(ada).toMatchObject({ label: 'Ada', displayName: 'Ada', nameSource: 'user' })
    // The same person again goes to the same voice.
    expect(db.assignSegment(segments[4]!.id, { personId: ada.personId! }).id).toBe(ada.id)
    expect(owners(meeting.id)).toEqual(['Ada', 'Speaker 1', 'Speaker 1', 'Speaker 1', 'Ada'])
  })

  it('marks speaker identification cut short by a quit as failed, so it can be retried', () => {
    const meeting = db.createMeeting({ title: 'Cut short', startedAt: 1 })
    db.updateMeeting(meeting.id, { status: 'ready', speakerStatus: 'running' })
    db.recoverInterruptedMeetings()
    expect(db.getMeeting(meeting.id)).toMatchObject({
      status: 'ready',
      speakerStatus: 'failed',
      speakerMessage: "Speakers couldn't be identified: the app closed while it was working on them.",
    })
  })

  it('stores live observations and forgets them with the meeting', () => {
    const meeting = db.createMeeting({ title: 'Live', startedAt: 1 })
    db.addObservation(meeting.id, { atMs: 1000, speaking: ['Ada'], self: 'Grace' })
    db.addObservation(meeting.id, { atMs: 500, speaking: [] })
    expect(db.listObservations(meeting.id)).toEqual({
      observations: [
        { atMs: 500, speaking: [] },
        { atMs: 1000, speaking: ['Ada'] },
      ],
      selfNames: ['Grace'],
    })
    db.deleteMeeting(meeting.id)
    expect(db.listObservations(meeting.id).observations).toEqual([])
  })
})

describe('listening clips', () => {
  it('cuts a clip from the spool, or points at the kept part once the spool is gone', async () => {
    const meeting = await recordedMeeting()
    db.replaceOthersTranscript(meeting.id, {
      voices: [{ key: 'v1', label: 'Speaker 1', personId: null, nameSource: null }],
      segments: [{ voice: 'v1', startMs: 2000, endMs: 12_000, text: 'a long line' }],
    })
    const speaker = db.listSpeakers(meeting.id)[0]!
    const clip = speakerClip(db, audio, speaker.id)
    expect(clip.kind).toBe('wav')
    if (clip.kind === 'wav') {
      expect(clip.durationMs).toBe(6000)
      expect(readWav(clip.data)?.samples.length).toBe(16_000 * 6)
    }
    await audio.removeSpools(meeting.id)
    expect(speakerClip(db, audio, speaker.id)).toMatchObject({ kind: 'webm', offsetMs: 4000, durationMs: 6000 })
  })
})

describe('remembered voices', () => {
  it('keeps clips only as short mono WAVs, cut to 10 s, and offers attendees first', () => {
    const voices = new VoiceStore(join(dir, 'voices'), db)
    const people = ['Ada', 'Grace', 'Priya Patel', 'Sam', 'Lin'].map((name) => db.savePerson({ name, email: name === 'Sam' ? 'sam@example.com' : null }))
    expect(() => voices.save(people[0]!.id, new Uint8Array([1, 2, 3]), null)).toThrow('not audio')
    expect(() => voices.save(people[0]!.id, encodeWav(new Int16Array(16_000)), null)).toThrow('too short')
    for (const person of people) voices.save(person.id, encodeWav(new Int16Array(16_000 * 12).fill(1)), null)
    expect(voices.list().map((clip) => [clip.personName, clip.durationMs])).toContainEqual(['Ada', 10_000])
    expect(readdirSync(join(dir, 'voices'))).toHaveLength(5)

    // With an attendee list, only attendees' clips are sent (by name or email); without one, any four.
    const offered = voices.references(['Priya Patel', 'Lin', 'sam@example.com', 'Nobody'])
    expect(offered.map((voice) => voice.id).sort()).toEqual([people[2]!.id, people[3]!.id, people[4]!.id].sort())
    expect(voices.references([])).toHaveLength(4)

    voices.remove(people[0]!.id)
    expect(existsSync(join(dir, 'voices', `${people[0]!.id}.wav`))).toBe(false)
    voices.removeAll()
    expect(voices.list()).toEqual([])
  })

  it('are recognised by the separator and named from the person', async () => {
    const meeting = await recordedMeeting()
    const priya = db.savePerson({ name: 'Priya Patel' })
    const voices = new VoiceStore(join(dir, 'voices'), db)
    voices.save(priya.id, encodeWav(new Int16Array(16_000 * 4).fill(3)), null)
    respond = streamSegments([{ speaker: 'Remembered 1', start: 3.5, end: 9, text: 'Hi all.' }])
    const t = refinerFor({ references: (attendees) => voices.references(attendees), settings: { speakers: { suggestNames: false } } })
    expect(await t.refiner.refine(meeting.id)).toBe('done')
    expect(knownNames(requests[0]!)).toEqual(['Remembered 1'])
    expect(db.listSpeakers(meeting.id).map((speaker) => [speaker.displayName, speaker.nameSource])).toEqual([['Priya Patel', 'voice']])
  })
})

describe('live names from the meeting app', () => {
  const rule: SpeakerWatchRule = { ...SPEAKER_WATCH_RULES[0]!, speakingClasses: ['is-talking'], verified: true }

  function setup(call: { appId: string; service: 'meet' | null } | null = { appId: 'chrome', service: 'meet' }) {
    const calls: { rule: SpeakerWatchRule; bundleIds: string[] }[] = []
    let unwatched = 0
    const helper: SpeakerWatchHelper = {
      watchSpeakers: async (watched, bundleIds) => {
        calls.push({ rule: watched, bundleIds })
        return true
      },
      unwatchSpeakers: () => unwatched++,
    }
    let now = 1_000_000
    const live = new LiveSpeakerNames({
      db,
      currentCall: () => call,
      rules: () => [rule],
      helper: () => helper,
      onChanged: () => {},
      now: () => now,
    })
    return { live, calls, unwatched: () => unwatched, tick: (ms: number) => (now += ms), startedAt: now }
  }

  it('watches the call app, stores what it reports and labels lines said under a name', () => {
    const t = setup()
    const meeting = db.createMeeting({ title: 'Call', startedAt: t.startedAt })
    t.live.start(meeting.id, t.startedAt)
    expect(t.calls[0]!.bundleIds).toEqual(['com.google.Chrome', 'org.chromium.Chromium'])
    expect(t.calls[0]!.rule.host).toBe('meet.google.com')
    for (let index = 0; index < 8; index++) {
      t.live.report({ speaking: ['Ada Lovelace'], self: 'Grace Hopper' })
      t.tick(500)
    }
    t.live.report({ speaking: [], self: null })
    const saved = db.addSegment(meeting.id, { speaker: 'others', startMs: 0, endMs: 3500, text: 'Hello there.' })
    const labelled = t.live.segment(meeting.id, saved)
    const speaker = db.getSpeaker(labelled.speakerId!)!
    expect(speaker).toMatchObject({ displayName: 'Ada Lovelace', nameSource: 'live', channel: 'others' })
    // A second line under the same name joins the same voice.
    const again = t.live.segment(meeting.id, db.addSegment(meeting.id, { speaker: 'others', startMs: 500, endMs: 3000, text: 'Yes.' }))
    expect(again.speakerId).toBe(speaker.id)
    // Your own lines are never relabelled.
    const mine: MeetingSegment = db.addSegment(meeting.id, { speaker: 'me', startMs: 0, endMs: 3000, text: 'Hi.' })
    expect(t.live.segment(meeting.id, mine).speakerId).toBeNull()
    const stored = db.listObservations(meeting.id)
    expect(stored.observations).toHaveLength(9)
    expect(stored.selfNames).toEqual(['Grace Hopper'])
    t.live.stop(meeting.id)
    expect(t.unwatched()).toBe(1)
  })

  it('does nothing for calls without a filled-in rule or outside detected calls', () => {
    const zoom = setup({ appId: 'zoom', service: null })
    const meeting = db.createMeeting({ title: 'Zoom', startedAt: 1 })
    zoom.live.start(meeting.id, 1)
    expect(zoom.calls).toEqual([])
    const none = setup(null)
    none.live.start(meeting.id, 1)
    expect(none.live.watching).toBeNull()
  })
})

describe('the notes server', () => {
  it('lists the voices of a meeting and finds meetings by who spoke', async () => {
    const meeting = await recordedMeeting()
    db.replaceOthersTranscript(meeting.id, {
      voices: [
        { key: 'v1', label: 'Speaker 1', personId: db.savePerson({ name: 'Priya Patel' }).id, nameSource: 'suggested' },
        { key: 'v2', label: 'Speaker 2', personId: null, nameSource: null },
      ],
      segments: [
        { voice: 'v1', startMs: 0, endMs: 1000, text: 'one' },
        { voice: 'v2', startMs: 1000, endMs: 2000, text: 'two' },
      ],
    })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await createNotesServer(db, 'test').connect(serverSide)
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(clientSide)
    const read = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[] }
      return result.content[0]!.text
    }
    expect(await read('get_meeting', { id: meeting.id, include_transcript: true })).toContain('Speakers: Priya Patel (suggested), Speaker 2')
    expect(await read('search_meetings', { query: 'Patel' })).toContain('speakers: Priya Patel (suggested), Speaker 2')
    await client.close()
  })
})
