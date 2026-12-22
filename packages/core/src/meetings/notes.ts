import type { Meeting, MeetingDetail, MeetingSegment, MeetingSpeaker } from '../types'
import { translationLanguageName, type Prompt } from '../prompts'
import { formatRoomTranscript } from './room'
import { namedSpeakers, speakerName } from './speakers'

export function formatTimestamp(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}

/** The transcript as plain lines: `[01:23] Me: …`, or the speaker's name when one is known. */
export function formatTranscript(segments: MeetingSegment[], speakers?: readonly MeetingSpeaker[]): string {
  return segments
    .map((segment) => `[${formatTimestamp(segment.startMs)}] ${speakerName(segment, speakers)}: ${segment.text}`)
    .join('\n')
}

/** A header line naming the people who are labelled by name in the transcript, if any. */
function namedSpeakersLine(segments: MeetingSegment[], speakers?: readonly MeetingSpeaker[]): string | null {
  const names = namedSpeakers(segments, speakers)
  return names.length > 0 ? `Speakers named in the transcript: ${names.join(', ')}` : null
}

const NOTES_SYSTEM = `You write the notes for a meeting from its transcript, for the person who recorded it. That person is "Me" in the transcript. Other people are labelled by name, or "Speaker 1", "Speaker 2"… when their voices were told apart but not named; each such label is one person. Lines labelled "Others" come from everyone else on one mixed channel, so different people there are not told apart unless they name each other.

Respond in exactly this layout, with nothing before or after it:

<title>A short, specific title for the meeting, under eight words</title>
<notes>
The notes, in Markdown.
</notes>
<action_items>
- Owner: what they will do
</action_items>

Notes: open with a two- or three-sentence summary. Then use the headings "## Key points", "## Decisions" (only if decisions were made) and "## Open questions" (only if some remain), each a bullet list. Be specific: names, numbers, dates, and the conclusion actually reached. Leave out small talk, and never add anything that was not said. If the recorder typed notes of their own, treat them as a signal of what mattered and make sure those points are covered.

Action items: only commitments that someone made or was given. One per line. The owner is "Me" for the recorder, the speaker's name or label when it was them (use names when the transcript gives them), and "Unassigned" otherwise. Leave the block empty when there are none.

The transcript comes from speech recognition and contains mis-hearings. Read it charitably, and prefer the glossary's spelling for names and terms. Write in the language the meeting was held in.`

export function buildNotesPrompt(input: {
  meeting: Meeting
  segments: MeetingSegment[]
  /** Named voices; lines from them are labelled with the name instead of the channel. */
  speakers?: readonly MeetingSpeaker[]
  vocabulary: string[]
  /** Whether the current title was chosen by a person and should be kept. */
  titleIsFinal: boolean
}): Prompt {
  const { meeting } = input
  const lines = [`Date: ${new Date(meeting.startedAt).toDateString()}`]
  if (input.titleIsFinal) lines.push(`Title: ${meeting.title}`)
  if (meeting.participants.length > 0) lines.push(`Participants: ${meeting.participants.join(', ')}`)
  const named = namedSpeakersLine(input.segments, input.speakers)
  if (named) lines.push(named)
  if (input.vocabulary.length > 0) lines.push(`Glossary: ${input.vocabulary.join(', ')}`)

  const parts = [`<meeting>\n${lines.join('\n')}\n</meeting>`]
  if (meeting.userNotes.trim()) parts.push(`<my_notes>\n${meeting.userNotes.trim()}\n</my_notes>`)
  parts.push(`<transcript>\n${formatTranscript(input.segments, input.speakers)}\n</transcript>`)
  return { system: NOTES_SYSTEM, user: parts.join('\n\n') }
}

export interface GeneratedNotes {
  title: string | null
  notes: string
  actionItems: { text: string; owner: string | null }[]
}

function block(response: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(response)
  return match?.[1]?.trim() ?? null
}

/** Reads the tagged layout back out. A reply that ignored the layout is kept whole as the notes. */
export function parseNotesResponse(response: string): GeneratedNotes {
  const notes = block(response, 'notes')
  if (notes === null) return { title: null, notes: response.trim(), actionItems: [] }

  const actionItems: GeneratedNotes['actionItems'] = []
  for (const line of (block(response, 'action_items') ?? '').split('\n')) {
    const item = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*(?:\[[ x]\]\s*)?/i, '').trim()
    if (!item) continue
    // "Owner: task", where the owner is a short name rather than the start of a sentence.
    const owned = /^([^:]{1,40}):\s+(.+)$/.exec(item)
    const owner = owned?.[1]?.trim() ?? null
    if (owned?.[2] && owner && !/[.!?]/.test(owner)) {
      actionItems.push({ text: owned[2].trim(), owner: /^unassigned$/i.test(owner) ? null : owner })
    } else {
      actionItems.push({ text: item, owner: null })
    }
  }
  const title = block(response, 'title')?.replace(/^["'“”]+|["'“”.]+$/g, '') || null
  return { title, notes, actionItems }
}

const MEETING_CHAT_SYSTEM = `You answer questions about one meeting, using only its notes and transcript below. In the transcript, "Me" is the person asking. Other people appear by name, or as "Speaker 1", "Speaker 2"… when their voices were told apart but not named; "Others" is everyone else on one mixed channel.

Answer directly and briefly. When you point to something specific, give its timestamp in square brackets, like [12:40]. If the material does not contain the answer, say so plainly rather than guessing. You can also draft things from the meeting when asked: a follow-up email, a summary for someone who missed it, a list of what each person owes.`

export function buildMeetingChatSystem(meeting: MeetingDetail): string {
  return meetingChatSystem(MEETING_CHAT_SYSTEM, meeting, formatTranscript(meeting.segments, meeting.speakers))
}

const ROOM_CHAT_SYSTEM = `You answer questions about one in-person meeting, recorded on the asker's phone, using only its notes and transcript below. One microphone picked up everyone in the room, so a line names its speaker only when the voices were told apart: by name, or as "Speaker 1", "Speaker 2"… when not named. A line without a name could be anyone, the person asking included.

Answer directly and briefly. When you point to something specific, give its timestamp in square brackets, like [12:40]. If the material does not contain the answer, say so plainly rather than guessing. You can also draft things from the meeting when asked: a follow-up email, a summary for someone who missed it, a list of what each person owes.`

/** System prompt for questions about one meeting recorded through one microphone (the phone's Notetaker). */
export function buildRoomChatSystem(meeting: MeetingDetail): string {
  return meetingChatSystem(ROOM_CHAT_SYSTEM, meeting, formatRoomTranscript(meeting.segments, meeting.speakers))
}

function meetingChatSystem(system: string, meeting: MeetingDetail, transcript: string): string {
  const header = [`Title: ${meeting.title}`, `Date: ${new Date(meeting.startedAt).toDateString()}`]
  if (meeting.participants.length > 0) header.push(`Participants: ${meeting.participants.join(', ')}`)
  const named = namedSpeakersLine(meeting.segments, meeting.speakers)
  if (named) header.push(named)
  const parts = [system, `<meeting>\n${header.join('\n')}\n</meeting>`]
  if (meeting.summary.trim()) parts.push(`<notes>\n${meeting.summary.trim()}\n</notes>`)
  if (meeting.userNotes.trim()) parts.push(`<my_notes>\n${meeting.userNotes.trim()}\n</my_notes>`)
  const open = meeting.todos.filter((todo) => !todo.done)
  if (open.length > 0) {
    parts.push(`<action_items>\n${open.map((todo) => `- ${todo.owner ?? 'Unassigned'}: ${todo.text}`).join('\n')}\n</action_items>`)
  }
  parts.push(`<transcript>\n${transcript}\n</transcript>`)
  return parts.join('\n\n')
}

const LIBRARY_CHAT_SYSTEM = `You answer questions using the notes from the user's meetings, given below. Each meeting has a title and a date.

Answer directly and briefly, and say which meeting each fact comes from (title and date). If the notes do not contain the answer, say so plainly rather than guessing. Only notes are included here, not full transcripts, so for exact wording suggest opening the meeting itself.`

/** System prompt for questions across many meetings: the notes of the ones most likely to matter. */
export function buildLibraryChatSystem(meetings: Meeting[]): string {
  if (meetings.length === 0) return `${LIBRARY_CHAT_SYSTEM}\n\n(There are no meetings with notes yet.)`
  const sections = meetings.map((meeting) => {
    const lines = [`Title: ${meeting.title}`, `Date: ${new Date(meeting.startedAt).toDateString()}`]
    if (meeting.participants.length > 0) lines.push(`Participants: ${meeting.participants.join(', ')}`)
    const body = meeting.summary.trim() || meeting.userNotes.trim() || '(No notes were generated for this meeting.)'
    return `<meeting>\n${lines.join('\n')}\n\n${body}\n</meeting>`
  })
  return `${LIBRARY_CHAT_SYSTEM}\n\n${sections.join('\n\n')}`
}

/**
 * A meeting as a standalone Markdown document, for copying out or saving to a file. `room`: the
 * meeting was recorded through one microphone (the phone's Notetaker), so a line names its speaker
 * only when the voices were told apart, never "Me" or "Others".
 */
export function meetingToMarkdown(meeting: MeetingDetail, options: { room?: boolean } = {}): string {
  const when = new Date(meeting.startedAt)
  const parts = [`# ${meeting.title}`, when.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })]
  if (meeting.participants.length > 0) parts.push(`**Participants:** ${meeting.participants.join(', ')}`)
  const speakers = namedSpeakers(meeting.segments, meeting.speakers)
  if (speakers.length > 0) parts.push(`**Speakers:** ${speakers.join(', ')}`)
  if (meeting.summary.trim()) parts.push(meeting.summary.trim())
  if (meeting.todos.length > 0) {
    const items = meeting.todos.map((todo) => `- [${todo.done ? 'x' : ' '}] ${todo.owner ? `${todo.owner}: ` : ''}${todo.text}`)
    parts.push(`## Action items\n\n${items.join('\n')}`)
  }
  if (meeting.userNotes.trim()) parts.push(`## My notes\n\n${meeting.userNotes.trim()}`)
  if (meeting.segments.length > 0) {
    // Lines translated during the meeting keep the original, with the translation quoted below it.
    const lines = meeting.segments.map((segment) => {
      const format = options.room ? formatRoomTranscript : formatTranscript
      const line = format([segment], meeting.speakers).replace(/\n/g, '\n\n')
      if (!segment.translation || !segment.translationLanguage) return line
      const into = translationLanguageName(segment.translationLanguage)
      const from = segment.sourceLanguage ? ` from ${translationLanguageName(segment.sourceLanguage)}` : ''
      // Every line of the translation stays inside the quote, however many it has.
      const quoted = segment.translation
        .trim()
        .split(/\r?\n/)
        .map((text) => (text.trim() ? `> ${text.trimEnd()}` : '>'))
      quoted[0] = `> *${into}${from}:* ${quoted[0]!.replace(/^> ?/, '')}`
      return `${line}\n${quoted.join('\n')}`
    })
    parts.push(`## Transcript\n\n${lines.join('\n\n')}`)
  }
  return `${parts.join('\n\n')}\n`
}
