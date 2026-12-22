import type { MeetingImportSource, MeetingSegment, Speaker } from '../../types'

/** A voice named in an imported file. `key` ties segments to it within one import. */
export interface ImportedSpeaker {
  key: string
  label: string
  channel: Speaker
}

export type ImportedSegment = Omit<MeetingSegment, 'id' | 'speakerId'> & {
  /** The {@link ImportedSpeaker.key} of whoever said it, when the file names them. */
  speakerKey?: string | null
}

/** One meeting read out of an export, ready to be stored. */
export interface ImportedMeetingRecord {
  source: MeetingImportSource
  /** Stable across re-imports of the same export, so a meeting is never imported twice. */
  importId: string
  title: string
  /** Epoch ms; `null` when the export does not say, and the caller picks a fallback. */
  startedAt: number | null
  /** Ready-made notes (Markdown), kept as they are. */
  summary: string
  /** What the user typed themselves. */
  userNotes: string
  speakers: ImportedSpeaker[]
  segments: ImportedSegment[]
}

/** A row or file that was left out, and why, so the import can report it. */
export interface ImportSkip {
  /** Where it was: a row number or a file name. */
  where: string
  reason: ImportSkipReason
}

export type ImportSkipReason =
  | 'no-id'
  | 'no-date'
  | 'too-large'
  | 'empty'
  | 'unreadable'
  | 'duplicate'
  | 'not-a-transcript'

export const SKIP_REASON_LABELS: Record<ImportSkipReason, string> = {
  'no-id': 'no id',
  'no-date': 'no date',
  'too-large': 'too large',
  empty: 'no text',
  unreadable: 'could not be read',
  duplicate: 'repeated in the export',
  'not-a-transcript': 'not a transcript',
}

/** The result of reading one export. */
export interface ParsedExport {
  meetings: ImportedMeetingRecord[]
  skipped: ImportSkip[]
}

/** Thrown when an export cannot be used at all (wrong file, over a hard limit). */
export class ImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImportError'
  }
}
