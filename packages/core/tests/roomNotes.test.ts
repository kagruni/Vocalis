import { describe, expect, it } from 'vitest'
import { buildMeetingChatSystem, buildRoomChatSystem, buildRoomNotesPrompt, formatRoomTranscript, gapMarkerText, isGapMarker, meetingToMarkdown, parseNotesResponse } from '../src/meetings'
import type { Meeting, MeetingSegment, MeetingSpeaker } from '../src/types'

const meeting: Meeting = {
  id: 'm1',
  title: 'Site visit',
  startedAt: Date.UTC(2026, 10, 20, 14),
  endedAt: null,
  status: 'recording',
  folderId: null,
  calendarEventId: 'e1',
  participants: ['Ana', 'Jo'],
  userNotes: 'ask about the roof',
  summary: '',
  error: null,
  pinned: false,
}

const segments: MeetingSegment[] = [
  { id: 1, speaker: 'me', startMs: 2000, endMs: 5000, text: 'Let us start with the roof.', speakerId: null },
  { id: 2, speaker: 'me', startMs: 61_000, endMs: 61_000, text: gapMarkerText(95_000, 'phone call'), speakerId: null },
  { id: 3, speaker: 'me', startMs: 160_000, endMs: 170_000, text: 'Ana will send the quote.', speakerId: 's1' },
]

const speakers: MeetingSpeaker[] = [
  { id: 's1', meetingId: 'm1', channel: 'me', label: 'Speaker 1', personId: 'p1', nameSource: 'user', createdAt: 0, displayName: 'Dana' },
]

describe('room notes (one microphone)', () => {
  it('marks pauses in words people can read, and recognises them', () => {
    expect(gapMarkerText(95_000, 'phone call')).toBe('(Recording paused for 1 min 35 s: phone call)')
    expect(gapMarkerText(400, null)).toBe('(Recording paused for 1 s)')
    expect(gapMarkerText(120_000, '  ')).toBe('(Recording paused for 2 min)')
    expect(isGapMarker(gapMarkerText(5000, null))).toBe(true)
    expect(isGapMarker('Recording paused is what she said')).toBe(false)
  })

  it('labels a line only when its voice has a name', () => {
    expect(formatRoomTranscript(segments, speakers).split('\n')).toEqual([
      '[00:02] Let us start with the roof.',
      '[01:01] (Recording paused for 1 min 35 s: phone call)',
      '[02:40] Dana: Ana will send the quote.',
    ])
    // Without the speaker list, nothing is attributed (never "Me" or "Others").
    expect(formatRoomTranscript(segments)).not.toMatch(/Me:|Others:/)
  })

  it('builds a prompt for an in-person recording, read back by the shared parser', () => {
    const prompt = buildRoomNotesPrompt({ meeting, segments, speakers, vocabulary: ['Kovac'], titleIsFinal: false })
    expect(prompt.system).toContain('One microphone picked up everyone in the room')
    expect(prompt.system).toContain('<action_items>')
    expect(prompt.user).toContain('Recorded: in person, on one phone')
    expect(prompt.user).toContain('Invited: Ana, Jo')
    expect(prompt.user).toContain('Speakers named in the transcript: Dana')
    expect(prompt.user).toContain('Glossary: Kovac')
    expect(prompt.user).toContain('<my_notes>\nask about the roof\n</my_notes>')
    expect(prompt.user).not.toContain('Title:')
    expect(buildRoomNotesPrompt({ meeting, segments, vocabulary: [], titleIsFinal: true }).user).toContain('Title: Site visit')

    const parsed = parseNotesResponse('<title>Roof quote</title>\n<notes>\nSummary.\n</notes>\n<action_items>\n- Ana: send the quote\n</action_items>')
    expect(parsed).toEqual({ title: 'Roof quote', notes: 'Summary.', actionItems: [{ text: 'send the quote', owner: 'Ana' }] })
  })

  it('asks about a phone meeting with the room transcript, never "Me" or "Others"', () => {
    const detail = { ...meeting, segments, speakers, todos: [] }
    const system = buildRoomChatSystem(detail)
    expect(system).toContain('One microphone picked up everyone in the room')
    expect(system).toContain('[02:40] Dana: Ana will send the quote.')
    expect(system).toContain('[00:02] Let us start with the roof.')
    expect(system).toContain('<my_notes>\nask about the roof\n</my_notes>')
    expect(system).not.toMatch(/\] (Me|Others):/)
    // Desktop's prompt is unchanged.
    expect(buildMeetingChatSystem(detail)).toContain('[00:02] Me: Let us start with the roof.')
  })

  it('exports a phone meeting as Markdown without channel labels, keeping translations', () => {
    const translated = [...segments, { id: 4, speaker: 'me' as const, startMs: 171_000, endMs: 175_000, text: 'Hasta luego.', speakerId: null, translation: 'See you later.', translationLanguage: 'en', sourceLanguage: 'es' }]
    const markdown = meetingToMarkdown({ ...meeting, segments: translated, speakers, todos: [] }, { room: true })
    expect(markdown).toContain('**Speakers:** Dana')
    expect(markdown).toContain('[00:02] Let us start with the roof.\n\n[01:01] (Recording paused')
    expect(markdown).toContain('[02:40] Dana: Ana will send the quote.')
    expect(markdown).toContain('[02:51] Hasta luego.\n> *English from Spanish:* See you later.')
    expect(markdown).not.toMatch(/\] (Me|Others):/)
    expect(meetingToMarkdown({ ...meeting, segments, speakers, todos: [] })).toContain('[00:02] Me: Let us start with the roof.')
  })
})
