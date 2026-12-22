// Meetings recorded in person through one microphone, as the phone's Notetaker does. Everyone in
// the room is on the same channel, so lines are not attributed to "Me" or "Others": a line is
// labelled only when speaker identification has named its voice. The notes come back in the same
// tagged layout as desktop's, so `parseNotesResponse` reads both.

import type { Meeting, MeetingSegment, MeetingSpeaker } from '../types'
import type { Prompt } from '../prompts'
import { formatTimestamp } from './notes'
import { CHANNEL_LABEL, namedSpeakers, speakerName } from './speakers'

const ROOM_NOTES_SYSTEM = `You write the notes for an in-person meeting from its transcript, for the person who recorded it on their phone. One microphone picked up everyone in the room, so the transcript does not say who spoke a line unless the line starts with a name. Where the words make it clear who is speaking (someone is addressed by name, or introduces themselves), you may say so; otherwise do not guess.

Respond in exactly this layout, with nothing before or after it:

<title>A short, specific title for the meeting, under eight words</title>
<notes>
The notes, in Markdown.
</notes>
<action_items>
- Owner: what they will do
</action_items>

Notes: open with a two- or three-sentence summary. Then use the headings "## Key points", "## Decisions" (only if decisions were made) and "## Open questions" (only if some remain), each a bullet list. Be specific: names, numbers, dates, and the conclusion actually reached. Leave out small talk, and never add anything that was not said. If the recorder typed notes of their own, treat them as a signal of what mattered and make sure those points are covered. Lines in parentheses mark where the recording was paused; nothing was heard then.

Action items: only commitments that someone made or was given. One per line. The owner is "Me" when the recorder clearly took it on ("I'll send it"), a name when one is clear, and "Unassigned" otherwise. Leave the block empty when there are none.

The transcript comes from speech recognition and contains mis-hearings. Read it charitably, and prefer the glossary's spelling for names and terms. Write in the language the meeting was held in.`

const GAP_PREFIX = '(Recording paused'

/**
 * The transcript line that marks a pause in recording (a phone call, Siri, another app taking the
 * microphone). Stored as an ordinary segment, so every view and export shows it in place.
 */
export function gapMarkerText(gapMs: number, reason: string | null): string {
  const seconds = Math.max(1, Math.round(gapMs / 1000))
  const length = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} s` : ''}`
  const why = reason?.trim()
  return `${GAP_PREFIX} for ${length}${why ? `: ${why}` : ''})`
}

/** Whether a segment is a pause marker rather than something said. */
export function isGapMarker(text: string): boolean {
  return text.startsWith(GAP_PREFIX)
}

/**
 * One line per segment, `[01:23] text`, with a name only where speaker identification has one
 * (`[01:23] Dana: text`). Pause markers stay as they are.
 */
export function formatRoomTranscript(segments: readonly MeetingSegment[], speakers?: readonly MeetingSpeaker[]): string {
  return segments
    .map((segment) => {
      const stamp = `[${formatTimestamp(segment.startMs)}]`
      if (isGapMarker(segment.text)) return `${stamp} ${segment.text}`
      const named = speakerName(segment, speakers)
      const label = named !== CHANNEL_LABEL[segment.speaker] ? `${named}: ` : ''
      return `${stamp} ${label}${segment.text}`
    })
    .join('\n')
}

/** The notes prompt for a meeting recorded through one microphone. Same inputs as `buildNotesPrompt`. */
export function buildRoomNotesPrompt(input: {
  meeting: Meeting
  segments: MeetingSegment[]
  speakers?: readonly MeetingSpeaker[]
  vocabulary: string[]
  titleIsFinal: boolean
}): Prompt {
  const { meeting } = input
  const lines = [`Date: ${new Date(meeting.startedAt).toDateString()}`, 'Recorded: in person, on one phone']
  if (input.titleIsFinal) lines.push(`Title: ${meeting.title}`)
  if (meeting.participants.length > 0) lines.push(`Invited: ${meeting.participants.join(', ')}`)
  const named = namedSpeakers(input.segments, input.speakers)
  if (named.length > 0) lines.push(`Speakers named in the transcript: ${named.join(', ')}`)
  if (input.vocabulary.length > 0) lines.push(`Glossary: ${input.vocabulary.join(', ')}`)

  const parts = [`<meeting>\n${lines.join('\n')}\n</meeting>`]
  if (meeting.userNotes.trim()) parts.push(`<my_notes>\n${meeting.userNotes.trim()}\n</my_notes>`)
  parts.push(`<transcript>\n${formatRoomTranscript(input.segments, input.speakers)}\n</transcript>`)
  return { system: ROOM_NOTES_SYSTEM, user: parts.join('\n\n') }
}
