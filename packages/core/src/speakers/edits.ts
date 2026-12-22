import type { MeetingSegment, MeetingSpeaker } from '../types'
import type { Span } from './separation'

// The pure parts of correcting speakers after a meeting: which lines "split from here" moves,
// how much each voice talked, rewriting names in the notes, and which separated lines inherit a
// live translation.

/**
 * The lines "split from here" moves to a new voice: this line and the ones after it from the same
 * voice, up to the first line by a different voice on the same channel. Lines on the other
 * channel (the user's own interjections) do not end the run.
 */
export function splitRun(segments: readonly MeetingSegment[], segmentId: number): number[] {
  const ordered = [...segments].sort((a, b) => a.startMs - b.startMs || a.id - b.id)
  const index = ordered.findIndex((segment) => segment.id === segmentId)
  const first = ordered[index]
  if (!first) return []
  const voice = first.speakerId ?? null
  const ids: number[] = []
  for (const segment of ordered.slice(index)) {
    if (segment.speaker !== first.speaker) continue
    if ((segment.speakerId ?? null) !== voice) break
    ids.push(segment.id)
  }
  return ids
}

/** Speaking time per speaker id. */
export function talkTimes(segments: readonly MeetingSegment[]): Map<string, number> {
  const times = new Map<string, number>()
  for (const segment of segments) {
    if (!segment.speakerId) continue
    times.set(segment.speakerId, (times.get(segment.speakerId) ?? 0) + Math.max(0, segment.endMs - segment.startMs))
  }
  return times
}

/** The spans of one speaker's lines. */
export function speakerSpans(segments: readonly MeetingSegment[], speakerId: string): Span[] {
  return segments.filter((segment) => segment.speakerId === speakerId).map(({ startMs, endMs }) => ({ startMs, endMs }))
}

/** The speakers' names when the notes were written, by speaker id: what the notes say now. */
export type NotesNames = Record<string, string>

export function notesNamesOf(speakers: readonly Pick<MeetingSpeaker, 'id' | 'displayName'>[]): NotesNames {
  return Object.fromEntries(speakers.map((speaker) => [speaker.id, speaker.displayName]))
}

/** Names that changed since the notes were written. Voices the notes never knew are left out. */
export function changedNames(written: NotesNames | null, speakers: readonly Pick<MeetingSpeaker, 'id' | 'displayName'>[]): { from: string; to: string }[] {
  if (!written) return []
  const changes: { from: string; to: string }[] = []
  for (const speaker of speakers) {
    const before = written[speaker.id]
    if (before === undefined || before === speaker.displayName || !before.trim()) continue
    if (changes.some((change) => change.from === before)) continue
    changes.push({ from: before, to: speaker.displayName })
  }
  return changes
}

const WORD_CHAR = /[\p{L}\p{N}]/u
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Rewrites names in text: every whole-word occurrence of each `from` becomes its `to`. Done in
 * one pass, so swapping two names ("Speaker 1" ↔ "Speaker 2") works.
 */
export function renameInText(text: string, changes: readonly { from: string; to: string }[]): string {
  const usable = changes.filter((change) => change.from.trim() && change.from !== change.to)
  if (usable.length === 0) return text
  // Longest first, so "Speaker 12" is not read as "Speaker 1" followed by "2".
  const sorted = [...usable].sort((a, b) => b.from.length - a.from.length)
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${sorted.map((change) => escape(change.from)).join('|')})(?![\\p{L}\\p{N}])`, 'gu')
  const lookup = new Map(sorted.map((change) => [change.from, change.to]))
  return text.replace(pattern, (match: string, offset: number) => {
    const to = lookup.get(match)
    if (to === undefined) return match
    // A rename to a longer form ("Sam" → "Sam Smith") leaves places that already say it alone.
    for (let at = to.indexOf(match); at !== -1; at = to.indexOf(match, at + 1)) {
      const start = offset - at
      const end = start + to.length
      const whole = start >= 0 && text.startsWith(to, start) && !WORD_CHAR.test(text[start - 1] ?? '') && !WORD_CHAR.test(text[end] ?? '')
      if (whole) return match
    }
    return to
  })
}

/**
 * Which live lines of the other side the separated transcript replaces: those inside the audio
 * that was actually sent (by their middle) that some separated line overlaps. Lines from parts
 * that were not sent, and speech the model left out, keep their live text.
 */
export function replacedLines<L extends Pick<MeetingSegment, 'startMs' | 'endMs'>>(lines: readonly L[], sent: readonly Span[], separated: readonly Span[]): L[] {
  const touches = (line: Span, other: Span): boolean => {
    const overlap = Math.min(line.endMs, other.endMs) - Math.max(line.startMs, other.startMs)
    if (overlap > 0) return true
    // Zero-length lines count when they fall inside.
    return overlap === 0 && (line.startMs === line.endMs || other.startMs === other.endMs) && line.startMs >= other.startMs && line.startMs <= other.endMs
  }
  return lines.filter((line) => {
    const middle = (line.startMs + line.endMs) / 2
    if (!sent.some((span) => middle >= span.startMs && middle < span.endMs)) return false
    return separated.some((segment) => touches(line, segment))
  })
}

/**
 * Which separated lines take a live translation, and into which language: a line is translated
 * when the lines it replaces were (translation can be switched on part-way through a meeting).
 */
export function translationLanguages(
  replaced: readonly Pick<MeetingSegment, 'startMs' | 'endMs' | 'translationLanguage'>[],
  lines: readonly Span[],
): (string | null)[] {
  return lines.map((line) => {
    let best: { language: string; overlap: number } | null = null
    for (const old of replaced) {
      if (!old.translationLanguage) continue
      const overlap = Math.min(line.endMs, old.endMs) - Math.max(line.startMs, old.startMs)
      // A zero-length line still counts when it falls inside a translated one.
      if (overlap < 0 || (overlap === 0 && !(line.startMs >= old.startMs && line.startMs <= old.endMs))) continue
      if (!best || overlap > best.overlap) best = { language: old.translationLanguage, overlap }
    }
    return best?.language ?? null
  })
}
