import { readFileSync } from 'node:fs'
import { encodeWav } from '@undertone/core/audio'
import { changedNames, notesNamesOf, renameInText } from '@undertone/core/speakers'
import type { Speaker } from '@undertone/core/types'
import type { SpeakerClip } from '@shared/types'
import type { Database } from '../../store/database'
import type { MeetingAudioStore } from '../audioStore'
import { listeningWindow } from './refine'

/** A clip of one voice to listen to: cut from the raw audio, or a kept part to decode in the page. */
export function speakerClip(
  db: Pick<Database, 'getSpeaker' | 'listSegments'>,
  audio: Pick<MeetingAudioStore, 'readPcm' | 'parts'>,
  speakerId: string,
): SpeakerClip {
  const speaker = db.getSpeaker(speakerId)
  if (!speaker) return { kind: 'none', message: 'That voice is no longer in this meeting.' }
  const span = listeningWindow(db.listSegments(speaker.meetingId), speakerId)
  if (!span) return { kind: 'none', message: 'This voice has no lines left to play.' }
  const channel: Speaker = speaker.channel
  const pcm = audio.readPcm(speaker.meetingId, channel, span.startMs, span.endMs)
  if (pcm && pcm.length > 0) return { kind: 'wav', data: encodeWav(pcm), durationMs: Math.round(pcm.length / 16) }
  const part = audio
    .parts(speaker.meetingId, channel)
    .filter((candidate) => candidate.offsetMs <= span.startMs)
    .at(-1)
  if (!part) return { kind: 'none', message: "This meeting's audio is no longer kept, so there is nothing to play." }
  return {
    kind: 'webm',
    data: new Uint8Array(readFileSync(part.file)),
    offsetMs: span.startMs - part.offsetMs,
    durationMs: span.endMs - span.startMs,
  }
}

/**
 * Carries renamed speakers into the notes and the meeting's action-item owners, word for word,
 * without asking the model to write them again. Returns false when there was nothing to change.
 */
export function refreshNotesNames(
  db: Pick<Database, 'getMeeting' | 'listSpeakers' | 'listTodos' | 'saveTodo' | 'updateMeeting'>,
  meetingId: string,
): boolean {
  const meeting = db.getMeeting(meetingId)
  if (!meeting) throw new Error('That meeting no longer exists')
  const speakers = db.listSpeakers(meetingId)
  const changes = changedNames(meeting.notesNames ?? null, speakers)
  if (changes.length === 0) return false
  for (const todo of db.listTodos({ meetingId })) {
    if (!todo.owner) continue
    const owner = renameInText(todo.owner, changes)
    if (owner !== todo.owner) db.saveTodo({ id: todo.id, text: todo.text, owner })
  }
  db.updateMeeting(meetingId, { summary: renameInText(meeting.summary, changes), notesNames: notesNamesOf(speakers) })
  return true
}
