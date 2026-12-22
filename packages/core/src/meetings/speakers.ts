import type { MeetingSegment, MeetingSpeaker, Speaker } from '../types'

/** What a line is attributed to when nobody is named: the channel it was recorded on. */
export const CHANNEL_LABEL: Record<Speaker, string> = { me: 'Me', others: 'Others' }

type SpeakerList = readonly Pick<MeetingSpeaker, 'id' | 'displayName'>[] | undefined

/**
 * Who said a line, by the display rule used everywhere (transcript, notes prompt, export, Ask,
 * the notes server): the named speaker when the segment has one, else the channel's label.
 */
export function speakerName(segment: Pick<MeetingSegment, 'speaker' | 'speakerId'>, speakers?: SpeakerList): string {
  if (segment.speakerId && speakers) {
    const named = speakers.find((speaker) => speaker.id === segment.speakerId)
    const name = named?.displayName.trim()
    if (name) return name
  }
  return CHANNEL_LABEL[segment.speaker]
}

/** The names that actually appear in a transcript, in order of first appearance. */
export function namedSpeakers(segments: readonly Pick<MeetingSegment, 'speaker' | 'speakerId'>[], speakers?: SpeakerList): string[] {
  const names = new Set<string>()
  for (const segment of segments) {
    const name = speakerName(segment, speakers)
    if (name !== CHANNEL_LABEL[segment.speaker]) names.add(name)
  }
  return [...names]
}

/** A speaker's display name: the linked person's name, or else the label. */
export function speakerDisplayName(label: string, personName: string | null | undefined): string {
  return personName?.trim() || label
}
