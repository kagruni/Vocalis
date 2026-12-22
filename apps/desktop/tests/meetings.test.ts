import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SAMPLE_RATE } from '@undertone/core/audio'
import { toFtsQuery } from '@undertone/core/db'
import { defaultSettings } from '@undertone/core/defaults'
import { meetingToMarkdown } from '@undertone/core/meetings'
import type { Prompt } from '@undertone/core/prompts'
import type { ChatTurn, LanguageModel } from '@undertone/core/providers'
import type { CalendarEvent, MeetingSegment, MeetingState, Speaker } from '@undertone/core/types'
import type { MeetingCaptureCommand } from '@shared/types'
import { askQuestion } from '../src/main/meetings/chat'
import { MeetingRecorder, type MeetingRecorderDeps } from '../src/main/meetings/recorder'
import { RealtimeTranscriber } from '@undertone/core/streaming'
import { wsConnect } from '../src/main/providers/realtime'
import { startStandIn, type StandIn } from './helpers/realtimeStandIn'
import { Database } from '../src/main/store/database'
import { applyPartial, type LivePartials } from '@shared/livePartials'

const seconds = (count: number): number => Math.round(count * SAMPLE_RATE)

/** Audio at a steady level: loud enough to count as speech, or silent. */
function audio(durationSeconds: number, level = 0.3): Int16Array {
  return new Int16Array(seconds(durationSeconds)).fill(Math.round(level * 32767))
}

describe('Database meetings', () => {
  let db: Database
  beforeEach(() => {
    db = new Database(':memory:')
  })
  afterEach(() => {
    db.close()
  })

  it('stores a meeting with its transcript, pinned ones first', () => {
    const older = db.createMeeting({ title: 'Older', startedAt: 1000 })
    const newer = db.createMeeting({ title: 'Newer', startedAt: 2000, participants: ['Priya'], calendarEventId: 'evt' })
    expect(db.listMeetings().map((meeting) => meeting.title)).toEqual(['Newer', 'Older'])
    expect(newer).toMatchObject({ status: 'recording', participants: ['Priya'], calendarEventId: 'evt', pinned: false })

    db.updateMeeting(older.id, { pinned: true })
    expect(db.listMeetings().map((meeting) => meeting.title)).toEqual(['Older', 'Newer'])

    db.addSegment(newer.id, { speaker: 'others', startMs: 5000, endMs: 9000, text: 'second' })
    db.addSegment(newer.id, { speaker: 'me', startMs: 0, endMs: 4000, text: 'first' })
    expect(db.getMeetingDetail(newer.id)?.segments.map((segment) => segment.text)).toEqual(['first', 'second'])
    expect(db.getMeetingDetail('missing')).toBeNull()
  })

  it('finds meetings by words in the title, notes or transcript', () => {
    const a = db.createMeeting({ title: 'Quarterly planning', startedAt: 1 })
    const b = db.createMeeting({ title: 'Design review', startedAt: 2 })
    db.addSegment(b.id, { speaker: 'others', startMs: 0, endMs: 1, text: 'The roadmap slips to March.' })
    db.indexMeeting(b.id)
    db.updateMeeting(a.id, { summary: 'Budget approved for hiring.' })

    expect(db.listMeetings({ search: 'roadm' }).map((meeting) => meeting.id)).toEqual([b.id])
    expect(db.listMeetings({ search: 'budget hiring' }).map((meeting) => meeting.id)).toEqual([a.id])
    expect(db.listMeetings({ search: 'budget roadmap' })).toEqual([])
    expect(db.listMeetings({ search: '"); DROP' })).toEqual([])
    expect(db.rankMeetings('what happened to the roadmap or the budget?', 5).sort()).toEqual([a.id, b.id].sort())
    expect(db.rankMeetings('the and', 5)).toEqual([])
    expect(toFtsQuery('  ship-date: Thursday!  ')).toBe('"ship"* "date"* "Thursday"*')
  })

  it('files meetings in folders and unfiles them when the folder goes', () => {
    const folder = db.saveFolder({ name: ' Clients ' })
    const meeting = db.createMeeting({ title: 'Kickoff', startedAt: 1 })
    db.createMeeting({ title: 'Other', startedAt: 2 })
    db.updateMeeting(meeting.id, { folderId: folder.id })
    expect(db.listMeetings({ folderId: folder.id }).map((found) => found.title)).toEqual(['Kickoff'])
    expect(db.saveFolder({ id: folder.id, name: 'Customers' }).name).toBe('Customers')
    expect(() => db.saveFolder({ name: '  ' })).toThrow()

    db.deleteFolder(folder.id)
    expect(db.getMeeting(meeting.id)?.folderId).toBeNull()
    expect(db.listFolders()).toEqual([])
  })

  it('tracks to-dos, and replaces generated ones without touching finished ones', () => {
    const meeting = db.createMeeting({ title: 'Sync', startedAt: 1 })
    const manual = db.saveTodo({ text: ' Buy stamps ' })
    expect(manual).toMatchObject({ text: 'Buy stamps', done: false, meetingId: null, meetingTitle: null })

    db.replaceMeetingTodos(meeting.id, [
      { text: 'Send notes', owner: 'Me' },
      { text: 'Book room', owner: null },
    ])
    const [first] = db.listTodos({ meetingId: meeting.id })
    const finished = db.saveTodo({ id: first!.id, text: first!.text, done: true })
    expect(finished.done).toBe(true)
    expect(finished.completedAt).not.toBeNull()
    expect(finished.meetingTitle).toBe('Sync')

    db.replaceMeetingTodos(meeting.id, [{ text: 'Fresh item', owner: 'Priya' }])
    const texts = db.listTodos({ meetingId: meeting.id }).map((todo) => `${todo.done ? 'x' : ' '} ${todo.text}`)
    expect(texts.sort()).toEqual(['  Fresh item', `x ${first!.text}`].sort())

    db.deleteMeeting(meeting.id)
    // Its to-dos outlive it, detached.
    expect(db.listTodos().every((todo) => todo.meetingId === null)).toBe(true)
    expect(db.listTodos()).toHaveLength(3)
    db.deleteTodo(manual.id)
    expect(() => db.saveTodo({ id: manual.id, text: 'gone' })).toThrow()
  })

  it('recovers meetings cut short by a quit', () => {
    const withAudio = db.createMeeting({ title: 'Had speech', startedAt: 1 })
    db.addSegment(withAudio.id, { speaker: 'me', startMs: 0, endMs: 1, text: 'hello' })
    const empty = db.createMeeting({ title: 'Silent', startedAt: 2 })
    const fine = db.createMeeting({ title: 'Done', startedAt: 3, status: 'ready' })

    expect(db.recoverInterruptedMeetings(5000).sort()).toEqual([withAudio.id, empty.id].sort())
    expect(db.getMeeting(withAudio.id)).toMatchObject({ status: 'ready', endedAt: 5000 })
    expect(db.getMeeting(withAudio.id)?.error).toMatch(/closed before/)
    expect(db.getMeeting(empty.id)?.status).toBe('failed')
    expect(db.getMeeting(fine.id)).toMatchObject({ status: 'ready', error: null })
  })

  it('exports a meeting as Markdown', () => {
    const meeting = db.createMeeting({ title: 'Sync', startedAt: Date.UTC(2026, 5, 15, 9), participants: ['Priya'] })
    db.updateMeeting(meeting.id, { summary: 'We agreed.', userNotes: 'my jotting' })
    db.addSegment(meeting.id, { speaker: 'me', startMs: 0, endMs: 1, text: 'Hello' })
    db.replaceMeetingTodos(meeting.id, [{ text: 'Send notes', owner: 'Me' }])
    const markdown = meetingToMarkdown(db.getMeetingDetail(meeting.id)!)
    expect(markdown).toContain('# Sync\n')
    expect(markdown).toContain('**Participants:** Priya')
    expect(markdown).toContain('We agreed.')
    expect(markdown).toContain('## Action items\n\n- [ ] Me: Send notes')
    expect(markdown).toContain('## My notes\n\nmy jotting')
    expect(markdown).toContain('## Transcript\n\n[00:00] Me: Hello')
  })
})

interface Harness {
  db: Database
  recorder: MeetingRecorder
  commands: MeetingCaptureCommand[]
  states: MeetingState[]
  segments: MeetingSegment[]
  prompts: Prompt[]
  world: {
    heard: (speaker: Speaker) => string | Error
    reply: string | Error | null
    event: CalendarEvent | null
    windowReady: boolean
  }
  /** Starts a meeting and plays the capture window's part of the handshake. */
  begin(options?: { title?: string; systemAudio?: boolean; warning?: string | null }): Promise<string>
  speak(speaker: Speaker, durationSeconds: number, level?: number): void
  /** Stops, answering the stop request the way the capture window would. */
  end(): Promise<void>
}

const NOTES_REPLY = `<title>Launch planning</title>
<notes>
We agreed to ship Thursday.
</notes>
<action_items>
- Me: send the release notes
</action_items>`

function harness(options: { openStream?: MeetingRecorderDeps['openStream']; transcribed?: Speaker[] } = {}): Harness & {
  partials: [Speaker, string, string][]
} {
  const partials: [Speaker, string, string][] = []
  const db = new Database(':memory:')
  const commands: MeetingCaptureCommand[] = []
  const states: MeetingState[] = []
  const segments: MeetingSegment[] = []
  const prompts: Prompt[] = []
  const world: Harness['world'] = {
    heard: (speaker) => (speaker === 'me' ? 'Shall we ship Thursday?' : 'Thursday works for us.'),
    reply: NOTES_REPLY,
    event: null,
    windowReady: true,
  }
  let transcribing: Speaker = 'me'
  const model: LanguageModel = {
    label: 'test-model',
    complete: async (prompt) => {
      prompts.push(prompt)
      if (world.reply instanceof Error) throw world.reply
      return world.reply ?? ''
    },
    chat: async () => '',
  }
  const recorder = new MeetingRecorder({
    db,
    send: (command) => {
      commands.push(command)
      return world.windowReady
    },
    settings: () => defaultSettings('darwin'),
    transcribe: async () => {
      options.transcribed?.push(transcribing)
      const result = world.heard(transcribing)
      if (result instanceof Error) throw result
      return { text: result, language: 'en' }
    },
    languageModel: () => (world.reply === null ? null : model),
    vocabulary: () => ['kubectl'],
    currentEvent: () => world.event,
    findEvent: (id) => (world.event?.id === id ? world.event : null),
    onState: (state) => states.push(state),
    onSegment: (_meetingId, segment) => segments.push(segment),
    onChanged: () => {},
    onTodosChanged: () => {},
    ...(options.openStream ? { openStream: options.openStream } : {}),
    onPartial: (_meetingId, speaker, turnId, text) => partials.push([speaker, turnId, text]),
  })

  let meetingId = ''
  return {
    partials,
    db,
    recorder,
    commands,
    states,
    segments,
    prompts,
    world,
    begin: async (options = {}) => {
      const starting = recorder.start(options.title ? { title: options.title } : {})
      meetingId = (commands.at(-1) as { meetingId: string }).meetingId
      recorder.handleEvent({
        type: 'started',
        meetingId,
        systemAudio: options.systemAudio ?? true,
        warning: options.warning ?? null,
      })
      await starting
      return meetingId
    },
    speak: (speaker, durationSeconds, level = 0.3) => {
      // The fake speech model answers by channel; chunks are transcribed in arrival order.
      transcribing = speaker
      recorder.handleEvent({ type: 'chunk', meetingId, channel: speaker, pcm: audio(durationSeconds, level).buffer as ArrayBuffer })
    },
    end: async () => {
      const stopping = recorder.stop()
      recorder.handleEvent({ type: 'stopped', meetingId })
      await stopping
    },
  }
}

describe('MeetingRecorder', () => {
  it('records, transcribes both channels and writes notes with action items', async () => {
    const t = harness()
    const id = await t.begin()
    expect(t.commands[0]).toMatchObject({ type: 'start', meetingId: id, systemAudio: 'loopback' })
    expect(t.recorder.getState()).toMatchObject({ status: 'recording', meetingId: id, systemAudio: true })

    t.speak('me', 2)
    await t.end()

    const detail = t.db.getMeetingDetail(id)!
    expect(detail).toMatchObject({ status: 'ready', title: 'Launch planning', summary: 'We agreed to ship Thursday.', error: null })
    expect(detail.endedAt).not.toBeNull()
    expect(detail.segments.map((segment) => [segment.speaker, segment.text])).toEqual([['me', 'Shall we ship Thursday?']])
    expect(detail.todos.map((todo) => [todo.owner, todo.text])).toEqual([['Me', 'send the release notes']])
    expect(t.prompts[0]?.user).toContain('[00:00] Me: Shall we ship Thursday?')
    expect(t.states.map((state) => state.status)).toEqual(['starting', 'recording', 'processing', 'idle'])
    expect(t.db.listMeetings({ search: 'thursday' })).toHaveLength(1)
    t.db.close()
  })

  it('reports live segments in order of arrival and skips silence', async () => {
    const t = harness()
    await t.begin()
    t.speak('others', 2, 0) // the other side said nothing: must not be sent for transcription
    t.speak('me', 2)
    await t.end()
    expect(t.segments.map((segment) => segment.speaker)).toEqual(['me'])
    t.db.close()
  })

  it('keeps a title the user or the calendar chose', async () => {
    const named = harness()
    const id = await named.begin({ title: 'Board prep' })
    named.speak('me', 1)
    await named.end()
    expect(named.db.getMeeting(id)?.title).toBe('Board prep')
    expect(named.prompts[0]?.user).toContain('Title: Board prep')
    named.db.close()

    const fromCalendar = harness()
    fromCalendar.world.event = {
      id: 'evt-1',
      title: 'Weekly sync',
      startAt: 0,
      endAt: 1,
      allDay: false,
      location: null,
      meetingUrl: null,
      attendees: ['Priya', 'Sam'],
    }
    const calendarId = await fromCalendar.begin()
    expect(fromCalendar.db.getMeeting(calendarId)).toMatchObject({
      title: 'Weekly sync',
      participants: ['Priya', 'Sam'],
      calendarEventId: 'evt-1',
    })
    fromCalendar.db.close()

    const renamed = harness()
    const renamedId = await renamed.begin()
    renamed.db.updateMeeting(renamedId, { title: 'My own title' })
    renamed.recorder.titleWasEdited(renamedId)
    renamed.speak('me', 1)
    await renamed.end()
    expect(renamed.db.getMeeting(renamedId)?.title).toBe('My own title')
    renamed.db.close()
  })

  it('surfaces a capture warning and still records', async () => {
    const t = harness()
    await t.begin({ systemAudio: false, warning: 'Only your microphone is being recorded.' })
    expect(t.recorder.getState()).toMatchObject({ status: 'recording', systemAudio: false, message: 'Only your microphone is being recorded.' })
    t.db.close()
  })

  it('fails cleanly when the microphone cannot be opened', async () => {
    const t = harness()
    const starting = t.recorder.start()
    const meetingId = (t.commands[0] as { meetingId: string }).meetingId
    t.recorder.handleEvent({ type: 'error', meetingId, message: 'Microphone access was denied' })
    await expect(starting).rejects.toThrow('Microphone access was denied')
    expect(t.db.getMeeting(meetingId)).toMatchObject({ status: 'failed', error: 'Microphone access was denied' })
    expect(t.recorder.getState()).toMatchObject({ status: 'idle', message: 'Microphone access was denied' })

    const unready = harness()
    unready.world.windowReady = false
    await expect(unready.recorder.start()).rejects.toThrow('not ready')
    t.db.close()
    unready.db.close()
  })

  it('marks a meeting with no speech as having no notes', async () => {
    const t = harness()
    const id = await t.begin()
    await t.end()
    expect(t.db.getMeeting(id)).toMatchObject({ status: 'failed', error: 'No speech was captured in this meeting.' })
    expect(t.prompts).toEqual([])
    t.db.close()
  })

  it('explains when transcription failed throughout', async () => {
    const t = harness()
    t.world.heard = () => new Error('Add a speech-to-text API key in Settings')
    const id = await t.begin()
    t.speak('me', 2)
    await t.end()
    expect(t.db.getMeeting(id)?.error).toBe('Nothing could be transcribed: Add a speech-to-text API key in Settings')
    t.db.close()
  })

  it('keeps the transcript when notes cannot be written, and can try again', async () => {
    const t = harness()
    t.world.reply = new Error('Anthropic is rate limiting requests')
    const id = await t.begin()
    t.speak('me', 2)
    await t.end()
    const failed = t.db.getMeetingDetail(id)!
    expect(failed.status).toBe('ready')
    expect(failed.summary).toBe('')
    expect(failed.error).toMatch(/could not be written \(Anthropic is rate limiting requests\)/)
    expect(failed.segments).toHaveLength(1)

    t.world.reply = NOTES_REPLY
    await t.recorder.regenerate(id)
    expect(t.db.getMeeting(id)).toMatchObject({ status: 'ready', summary: 'We agreed to ship Thursday.', error: null })
    t.db.close()
  })

  it('saves the transcript without notes when no model is configured', async () => {
    const t = harness()
    t.world.reply = null
    const id = await t.begin()
    t.speak('me', 2)
    await t.end()
    expect(t.db.getMeeting(id)).toMatchObject({ status: 'ready', summary: '' })
    expect(t.db.getMeeting(id)?.error).toMatch(/cleanup model is switched off/)
    t.db.close()
  })

  it('returns the meeting already in progress instead of starting another', async () => {
    const t = harness()
    const id = await t.begin()
    expect((await t.recorder.start()).id).toBe(id)
    expect(t.commands.filter((command) => command.type === 'start')).toHaveLength(1)
    await expect(t.recorder.regenerate(id)).rejects.toThrow('still being recorded')
    t.db.close()
  })

  it('stops by itself at the length limit', async () => {
    vi.useFakeTimers()
    try {
      const t = harness()
      const id = await t.begin()
      t.speak('me', 2)
      await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
      expect(t.commands.at(-1)).toEqual({ type: 'stop', meetingId: id })
      // The capture window never confirms here; the recorder carries on after its own timeout.
      await vi.advanceTimersByTimeAsync(3500)
      await vi.advanceTimersByTimeAsync(0)
      expect(t.db.getMeeting(id)?.status).toBe('ready')
      t.db.close()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('askQuestion', () => {
  function setup(reply: string | null = 'They agreed on Thursday [01:05].') {
    const db = new Database(':memory:')
    const calls: { system: string; turns: ChatTurn[] }[] = []
    const model: LanguageModel = {
      label: 'test-model',
      complete: async () => '',
      chat: async (system, turns) => {
        calls.push({ system, turns })
        return reply ?? ''
      },
    }
    return { db, calls, deps: { db, languageModel: () => (reply === null ? null : model) } }
  }

  it('answers about one meeting from its notes and transcript, remembering the thread', async () => {
    const t = setup()
    const meeting = t.db.createMeeting({ title: 'Launch sync', startedAt: Date.UTC(2026, 5, 15) })
    t.db.updateMeeting(meeting.id, { summary: 'Ship Thursday.' })
    t.db.addSegment(meeting.id, { speaker: 'others', startMs: 65_000, endMs: 70_000, text: 'Thursday works.' })
    const thread = `meeting:${meeting.id}`

    const answer = await askQuestion(thread, ' When do we ship? ', t.deps)
    expect(answer).toMatchObject({ role: 'assistant', content: 'They agreed on Thursday [01:05].', threadId: thread })
    expect(t.calls[0]?.system).toContain('Title: Launch sync')
    expect(t.calls[0]?.system).toContain('<notes>\nShip Thursday.\n</notes>')
    expect(t.calls[0]?.system).toContain('[01:05] Others: Thursday works.')
    expect(t.calls[0]?.turns).toEqual([{ role: 'user', content: 'When do we ship?' }])

    await askQuestion(thread, 'Who said so?', t.deps)
    expect(t.calls[1]?.turns).toEqual([
      { role: 'user', content: 'When do we ship?' },
      { role: 'assistant', content: 'They agreed on Thursday [01:05].' },
      { role: 'user', content: 'Who said so?' },
    ])
    expect(t.db.listChat(thread).map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    t.db.close()
  })

  it('answers across meetings from the most relevant notes', async () => {
    const t = setup('Budget was approved in Quarterly planning.')
    const planning = t.db.createMeeting({ title: 'Quarterly planning', startedAt: Date.UTC(2026, 3, 1) })
    t.db.updateMeeting(planning.id, { summary: 'Budget approved for hiring.' })
    const design = t.db.createMeeting({ title: 'Design review', startedAt: Date.UTC(2026, 5, 1) })
    t.db.updateMeeting(design.id, { summary: 'New palette chosen.' })

    await askQuestion('all', 'What happened with the budget?', t.deps)
    const system = t.calls[0]?.system ?? ''
    expect(system).toContain('Budget approved for hiring.')
    expect(system).toContain('New palette chosen.')
    // The meeting that matches the question is listed ahead of the merely recent one.
    expect(system.indexOf('Quarterly planning')).toBeLessThan(system.indexOf('Design review'))
    t.db.close()
  })

  it('refuses without a question, a model or a meeting', async () => {
    const t = setup()
    await expect(askQuestion('all', '   ', t.deps)).rejects.toThrow('Type a question')
    await expect(askQuestion('meeting:nope', 'hi', t.deps)).rejects.toThrow('no longer exists')
    await expect(askQuestion('all', 'hi', setup(null).deps)).rejects.toThrow('needs a cleanup model')
    expect(t.db.listChat('all')).toEqual([])
    t.db.close()
  })
})

describe('live lines in the hub', () => {
  it('keeps two channels apart even when their turn ids are equal', () => {
    let lines: LivePartials = {}
    lines = applyPartial(lines, 'me', 'turn-1', 'shall we')
    lines = applyPartial(lines, 'others', 'turn-1', 'thursday works')
    expect(Object.values(lines)).toEqual([
      { speaker: 'me', text: 'shall we' },
      { speaker: 'others', text: 'thursday works' },
    ])
    // One channel's final clears only its own line.
    lines = applyPartial(lines, 'me', 'turn-1', '')
    expect(Object.values(lines)).toEqual([{ speaker: 'others', text: 'thursday works' }])
  })
})

describe('MeetingRecorder with a live transcript', () => {
  let standIn: StandIn
  afterEach(async () => {
    await standIn?.close()
  })
  const streaming = (base: string): MeetingRecorderDeps['openStream'] => (open) =>
    new RealtimeTranscriber({ baseUrl: base, apiKey: 'sk-test', model: 'gpt-live-transcribe', connect: wsConnect }).start(open)
  const silent = (durationSeconds: number) => audio(durationSeconds, 0)

  it('streams each channel, shows partials, and saves finals as segments timed from our own offsets', async () => {
    standIn = await startStandIn({ deltasBeforeCommitted: true, transcript: (turn) => `Turn ${turn} final.` })
    const t = harness({ openStream: streaming(standIn.baseUrl) })
    const id = await t.begin()
    const chunk = (speaker: Speaker, pcm: Int16Array): void =>
      t.recorder.handleEvent({ type: 'chunk', meetingId: id, channel: speaker, pcm: pcm.buffer as ArrayBuffer })
    // Me: a second of quiet, a second and a half of speech, then quiet again.
    chunk('me', silent(1))
    chunk('me', audio(1.5))
    chunk('me', silent(1))
    // The other side says nothing at all.
    chunk('others', silent(3.5))
    await vi.waitFor(() => expect(t.segments).toHaveLength(1), { timeout: 3000 })
    await t.end()

    const detail = t.db.getMeetingDetail(id)!
    expect(detail.segments.map((segment) => [segment.speaker, segment.startMs, segment.endMs, segment.text])).toEqual([
      ['me', 700, 2800, 'Turn 1 final.'],
    ])
    expect(detail.status).toBe('ready')
    // The partial was shown, then cleared when its final was saved.
    expect(t.partials).toEqual([
      ['me', 'me-1', 'hearing'],
      ['me', 'me-1', ''],
    ])
    // Only speech plus 300 ms either side went up, at 24 kHz; the silent channel sent nothing.
    const sent = standIn.connections.map((connection) => connection.appendedSamples).sort((a, b) => b - a)
    expect(sent[0]).toBeGreaterThanOrEqual(2100 * 24 - 2)
    expect(sent[0]).toBeLessThanOrEqual(2100 * 24)
    expect(sent[1]).toBe(0)
    t.db.close()
  })

  it('keeps both channels\' live lines apart when they speak at once', async () => {
    standIn = await startStandIn({ deltasBeforeCommitted: true, finalDelayMs: 300 })
    const t = harness({ openStream: streaming(standIn.baseUrl) })
    const id = await t.begin()
    const chunk = (speaker: Speaker, pcm: Int16Array): void =>
      t.recorder.handleEvent({ type: 'chunk', meetingId: id, channel: speaker, pcm: pcm.buffer as ArrayBuffer })
    chunk('me', audio(1))
    chunk('others', audio(1))
    await vi.waitFor(() => expect(t.partials.filter(([, , text]) => text)).toHaveLength(2), { timeout: 3000 })
    // Each channel's first turn, with ids of its own...
    const shown = t.partials.filter(([, , text]) => text)
    expect(shown.map(([speaker, turnId]) => [speaker, turnId]).sort()).toEqual([
      ['me', 'me-1'],
      ['others', 'others-1'],
    ])
    // ...and the hub shows two lines, whichever order they came in.
    let lines: LivePartials = {}
    for (const [speaker, turnId, text] of shown) lines = applyPartial(lines, speaker, turnId, text)
    expect(Object.values(lines).map((line) => line.speaker).sort()).toEqual(['me', 'others'])
    chunk('me', audio(1, 0))
    chunk('others', audio(1, 0))
    await t.end()
    expect(t.segments).toHaveLength(2)
    t.db.close()
  })

  it('commits the turn in progress when the meeting stops, and waits for its final', async () => {
    standIn = await startStandIn({ finalDelayMs: 200, transcript: () => 'Said right at the end.' })
    const t = harness({ openStream: streaming(standIn.baseUrl) })
    await t.begin()
    t.speak('others', 2)
    await t.end()
    expect(t.segments.map((segment) => [segment.speaker, segment.startMs, segment.text])).toEqual([['others', 0, 'Said right at the end.']])
    expect(t.prompts[0]?.user).toContain('Said right at the end.')
    t.db.close()
  })

  it('sends turns the stream loses to the file model, so nothing said is lost', async () => {
    standIn = await startStandIn({ failTurns: [1], refuseSession: null })
    const transcribed: Speaker[] = []
    const t = harness({ openStream: streaming(standIn.baseUrl), transcribed })
    await t.begin()
    t.speak('me', 2)
    await t.end()
    expect(transcribed).toEqual(['me'])
    expect(t.segments.map((segment) => segment.text)).toEqual(['Shall we ship Thursday?'])
    t.db.close()
  })

  it('without streaming, transcribes in short pieces so the transcript keeps up', async () => {
    const transcribed: Speaker[] = []
    const t = harness({ openStream: () => null, transcribed })
    await t.begin()
    // No pauses: past the 12 s maximum it is cut within the last 3 s; the rest goes when it stops.
    t.speak('me', 14)
    await vi.waitFor(() => expect(t.segments).toHaveLength(1))
    expect(t.segments[0]).toMatchObject({ startMs: 0, endMs: 11_050 })
    await t.end()
    expect(t.segments.map((segment) => [segment.startMs, segment.endMs])).toEqual([
      [0, 11_050],
      [11_050, 14_000],
    ])
    expect(transcribed).toEqual(['me', 'me'])
    t.db.close()
  })
})
