import { describe, expect, it } from 'vitest'
import {
  buildMeetingChatSystem,
  buildNotesPrompt,
  formatTranscript,
  meetingToMarkdown,
  namedSpeakers,
  speakerDisplayName,
  speakerName,
} from '../src/meetings'
import { MIGRATIONS } from '../src/db'
import type { MeetingDetail, MeetingSegment, MeetingSpeaker } from '../src/types'

const ada: MeetingSpeaker = {
  id: 'spk-ada',
  meetingId: 'm1',
  channel: 'others',
  label: 'Speaker 2',
  personId: 'p1',
  nameSource: 'user',
  createdAt: 1,
  displayName: 'Ada Lovelace',
}

const segments: MeetingSegment[] = [
  { id: 1, speaker: 'me', startMs: 0, endMs: 2000, text: 'Shall we ship Thursday?' },
  { id: 2, speaker: 'others', startMs: 2500, endMs: 4000, text: 'Thursday works.', speakerId: 'spk-ada' },
  { id: 3, speaker: 'others', startMs: 4500, endMs: 5000, text: 'Agreed.', speakerId: null },
  { id: 4, speaker: 'others', startMs: 6000, endMs: 7000, text: 'Orphaned id.', speakerId: 'gone' },
]

const meeting: MeetingDetail = {
  id: 'm1',
  title: 'Launch',
  startedAt: Date.UTC(2026, 5, 15, 9),
  endedAt: Date.UTC(2026, 5, 15, 10),
  status: 'ready',
  folderId: null,
  calendarEventId: null,
  participants: [],
  userNotes: '',
  summary: 'Ship Thursday.',
  error: null,
  pinned: false,
  segments,
  todos: [],
  speakers: [ada],
}

describe('speaker display rule', () => {
  it('names a segment by its speaker, else by its channel', () => {
    expect(segments.map((segment) => speakerName(segment, [ada]))).toEqual(['Me', 'Ada Lovelace', 'Others', 'Others'])
    // With no speaker list, everything falls back to the channel.
    expect(speakerName(segments[1]!)).toBe('Others')
    expect(speakerName(segments[1]!, [{ ...ada, displayName: '  ' }])).toBe('Others')
  })

  it('prefers the person over the label', () => {
    expect(speakerDisplayName('Speaker 2', 'Ada')).toBe('Ada')
    expect(speakerDisplayName('Speaker 2', null)).toBe('Speaker 2')
    expect(speakerDisplayName('Speaker 2', ' ')).toBe('Speaker 2')
  })

  it('lists the names that appear', () => {
    expect(namedSpeakers(segments, [ada])).toEqual(['Ada Lovelace'])
    expect(namedSpeakers(segments)).toEqual([])
  })

  it('is applied in the transcript text, the notes prompt, Ask and the Markdown export', () => {
    expect(formatTranscript(segments, [ada])).toBe(
      '[00:00] Me: Shall we ship Thursday?\n[00:02] Ada Lovelace: Thursday works.\n[00:04] Others: Agreed.\n[00:06] Others: Orphaned id.',
    )
    const prompt = buildNotesPrompt({ meeting, segments, speakers: [ada], vocabulary: [], titleIsFinal: true })
    expect(prompt.user).toContain('Speakers named in the transcript: Ada Lovelace')
    expect(prompt.user).toContain('[00:02] Ada Lovelace: Thursday works.')
    const unnamed = buildNotesPrompt({ meeting, segments, vocabulary: [], titleIsFinal: true })
    expect(unnamed.user).not.toContain('Speakers named')
    expect(unnamed.user).toContain('[00:02] Others: Thursday works.')

    expect(buildMeetingChatSystem(meeting)).toContain('[00:02] Ada Lovelace: Thursday works.')
    expect(meetingToMarkdown(meeting)).toContain('[00:02] Ada Lovelace: Thursday works.')
  })
})

describe('migration 3', () => {
  it('adds people, meeting speakers, segment speakers and import columns', () => {
    const step = MIGRATIONS[2] ?? ''
    expect(step).toMatch(/CREATE TABLE people/)
    expect(step).toMatch(/CREATE TABLE meeting_speakers/)
    expect(step).toMatch(/ALTER TABLE meeting_segments ADD COLUMN speaker_id/)
    expect(step).toMatch(/CREATE UNIQUE INDEX meetings_import ON meetings \(import_source, import_id\) WHERE import_id IS NOT NULL/)
  })
})
