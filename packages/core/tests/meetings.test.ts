import { describe, expect, it } from 'vitest'
import { ChannelChunker, SAMPLE_RATE } from '../src/audio'
import {
  buildNotesPrompt,
  formatTimestamp,
  formatTranscript,
  importMeetingFile,
  parseNotesResponse,
} from '../src/meetings'
import type { Meeting, MeetingSegment } from '../src/types'

const seconds = (count: number): number => Math.round(count * SAMPLE_RATE)

/** Audio at a steady level: loud enough to count as speech, or silent. */
function audio(durationSeconds: number, level = 0.3): Int16Array {
  return new Int16Array(seconds(durationSeconds)).fill(Math.round(level * 32767))
}

describe('ChannelChunker', () => {
  it('holds audio until enough has built up', () => {
    const chunker = new ChannelChunker({ targetMs: 5000, maxMs: 9000, searchMs: 2000 })
    expect(chunker.append(audio(3))).toEqual([])
    const rest = chunker.flush()
    expect(rest).toMatchObject({ startMs: 0, endMs: 3000 })
    expect(rest?.peakLevel).toBeCloseTo(0.3, 2)
  })

  it('cuts in a pause once the target length is reached', () => {
    const chunker = new ChannelChunker({ targetMs: 5000, maxMs: 9000, searchMs: 2000 })
    chunker.append(audio(4.2))
    chunker.append(audio(0.4, 0)) // a gap between phrases, 4.2 s to 4.6 s
    const chunks = chunker.append(audio(1))
    expect(chunks).toHaveLength(1)
    expect(chunks[0]?.startMs).toBe(0)
    expect(chunks[0]?.endMs).toBeGreaterThanOrEqual(4200)
    expect(chunks[0]?.endMs).toBeLessThanOrEqual(4600)
    // What follows the cut starts exactly where the chunk ended.
    expect(chunker.flush()).toMatchObject({ startMs: chunks[0]?.endMs, endMs: 5600 })
  })

  it('keeps waiting through continuous speech, then cuts anyway at the limit', () => {
    const chunker = new ChannelChunker({ targetMs: 5000, maxMs: 9000, searchMs: 2000 })
    expect(chunker.append(audio(7))).toEqual([])
    const chunks = chunker.append(audio(2.5))
    expect(chunks).toHaveLength(1)
    expect(chunks[0]?.endMs).toBeGreaterThan(7000)
  })

  it('drops a leftover too short to hold a word, without losing its place', () => {
    const chunker = new ChannelChunker({ targetMs: 5000, maxMs: 9000, searchMs: 2000 })
    chunker.append(audio(0.2))
    expect(chunker.flush()).toBeNull()
    chunker.append(audio(1))
    expect(chunker.flush()).toMatchObject({ startMs: 200, endMs: 1200 })
  })
})

describe('meeting notes', () => {
  const segments: MeetingSegment[] = [
    { id: 1, speaker: 'me', startMs: 0, endMs: 4000, text: 'Shall we ship on Thursday?' },
    { id: 2, speaker: 'others', startMs: 65_000, endMs: 70_000, text: 'Thursday works.' },
  ]

  it('formats timestamps and transcripts', () => {
    expect(formatTimestamp(65_000)).toBe('01:05')
    expect(formatTimestamp(3_725_000)).toBe('1:02:05')
    expect(formatTranscript(segments)).toBe('[00:00] Me: Shall we ship on Thursday?\n[01:05] Others: Thursday works.')
  })

  it('reads the tagged layout, with owners on action items', () => {
    const parsed = parseNotesResponse(`<title>"Launch date review."</title>
<notes>
The team agreed to ship Thursday.

## Decisions
- Ship on Thursday
</notes>
<action_items>
- Me: send the release notes
- Priya: book the launch review
- Unassigned: confirm the venue
* Note: this one keeps its colon text
1. Check the staging build before then. It matters: a lot.
</action_items>`)
    expect(parsed.title).toBe('Launch date review')
    expect(parsed.notes).toBe('The team agreed to ship Thursday.\n\n## Decisions\n- Ship on Thursday')
    expect(parsed.actionItems).toEqual([
      { text: 'send the release notes', owner: 'Me' },
      { text: 'book the launch review', owner: 'Priya' },
      { text: 'confirm the venue', owner: null },
      { text: 'this one keeps its colon text', owner: 'Note' },
      { text: 'Check the staging build before then. It matters: a lot.', owner: null },
    ])
  })

  it('keeps a reply that ignored the layout as the notes', () => {
    expect(parseNotesResponse('  Just a paragraph of notes.  ')).toEqual({
      title: null,
      notes: 'Just a paragraph of notes.',
      actionItems: [],
    })
  })

  it('builds the prompt from the transcript, the user’s notes and the glossary', () => {
    const stored: Meeting = {
      id: 'm1',
      title: 'Weekly sync',
      startedAt: Date.UTC(2026, 5, 15, 9),
      endedAt: null,
      status: 'recording',
      folderId: null,
      calendarEventId: null,
      participants: ['Priya', 'Sam'],
      userNotes: 'budget is the main thing',
      summary: '',
      error: null,
      pinned: false,
    }
    const prompt = buildNotesPrompt({ meeting: stored, segments, vocabulary: ['kubectl'], titleIsFinal: true })
    expect(prompt.user).toContain('Title: Weekly sync')
    expect(prompt.user).toContain('Participants: Priya, Sam')
    expect(prompt.user).toContain('Glossary: kubectl')
    expect(prompt.user).toContain('<my_notes>\nbudget is the main thing\n</my_notes>')
    expect(prompt.user).toContain('[01:05] Others: Thursday works.')
    // A made-up title is not passed in, so the model proposes its own.
    expect(buildNotesPrompt({ meeting: stored, segments, vocabulary: [], titleIsFinal: false }).user).not.toContain('Title:')
  })
})

describe('importMeetingFile', () => {
  it('reads WebVTT cues with speaker tags', () => {
    const imported = importMeetingFile(
      'call.vtt',
      'WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.500\n<v Ada>Hello <b>there</b>\n\n00:01:05.000 --> 00:01:08.000\nSecond line\ncontinues here\n',
    )
    expect(imported.segments).toEqual([
      { speaker: 'others', startMs: 1000, endMs: 4500, text: 'Hello there', speakerKey: 'ada' },
      { speaker: 'others', startMs: 65_000, endMs: 68_000, text: 'Second line continues here' },
    ])
    expect(imported.speakers).toEqual([{ key: 'ada', label: 'Ada', channel: 'others' }])
  })

  it('reads SubRip timing', () => {
    const imported = importMeetingFile('call.srt', '1\n00:00:02,000 --> 00:00:03,250\nHi\n')
    expect(imported.segments).toEqual([{ speaker: 'others', startMs: 2000, endMs: 3250, text: 'Hi' }])
  })

  it('treats plain text as a transcript and Markdown as notes', () => {
    const text = importMeetingFile('call.txt', '[00:10] Ada: first\nno stamp here\n\n(1:02:03) later\n')
    expect(text.segments.map((segment) => [segment.startMs, segment.text])).toEqual([
      [10_000, 'Ada: first'],
      [10_000, 'no stamp here'],
      [3_723_000, 'later'],
    ])
    expect(importMeetingFile('notes.md', '# Notes\n\n- a point\n')).toEqual({ summary: '# Notes\n\n- a point', segments: [], speakers: [] })
  })
})
