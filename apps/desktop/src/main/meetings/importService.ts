import { readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import {
  ImportError,
  fingerprint,
  importMeetingFile,
  parseGranolaCsv,
  parseOtterExport,
  type ImportResult,
  type ImportSkip,
  type ImportedMeetingRecord,
  type ParsedExport,
} from '@undertone/core/meetings'
import type { Meeting, MeetingImportSource } from '@undertone/core/types'
import type { Database } from '../store/database'
import { EXPORT_LIMITS, readOtterFolder, readOtterZip, readTextExport } from './exportFiles'

type ImportDb = Pick<Database, 'importMeeting' | 'findImported'>

/** Single transcript or notes files larger than this are almost certainly not one. */
const MAX_FILE_BYTES = 16 * 1024 * 1024

/**
 * Imports one transcript (`.vtt`, `.srt`, `.txt`) or notes file (`.md`). The same file imported
 * again finds the meeting it made the first time instead of adding another.
 */
export function importTranscriptFile(db: ImportDb, path: string): { meeting: Meeting; created: boolean } {
  const info = statSync(path)
  if (info.size > MAX_FILE_BYTES) throw new Error('That file is too large to be a transcript')
  const name = basename(path)
  const contents = readFileSync(path, 'utf8').replace(/^﻿/, '')
  const imported = importMeetingFile(name, contents)
  if (!imported.summary && imported.segments.length === 0) throw new Error('That file has no text in it')

  const record: ImportedMeetingRecord = {
    source: 'file',
    importId: fingerprint(`${name}\n${contents}`),
    title: name.replace(/\.[^.]+$/, ''),
    startedAt: Math.round(info.mtimeMs),
    summary: imported.summary,
    userNotes: '',
    speakers: imported.speakers,
    segments: imported.segments,
  }
  const existing = db.findImported(record.source, record.importId)
  if (existing) return { meeting: existing, created: false }
  const meeting = db.importMeeting(record, Math.round(info.mtimeMs))
  if (!meeting) throw new Error('The meeting could not be imported')
  return { meeting, created: true }
}

/**
 * Stores every meeting read from an export. Meetings already imported from the same export are
 * left as they are (and counted); nothing is regenerated, so imported notes stay as written.
 */
export function storeImport(
  db: ImportDb,
  source: MeetingImportSource,
  parsed: ParsedExport,
  options: { now?: number; skipped?: ImportSkip[] } = {},
): ImportResult {
  const now = options.now ?? Date.now()
  const result: ImportResult = { source, imported: 0, existing: 0, skipped: [...(options.skipped ?? []), ...parsed.skipped], firstMeetingId: null }
  // Afterwards, open the newest meeting that was added, or the newest found if none was new.
  let newestAdded: Meeting | null = null
  let newestFound: Meeting | null = null
  const newer = (meeting: Meeting, than: Meeting | null): boolean => !than || meeting.startedAt > than.startedAt
  for (const record of parsed.meetings) {
    const existing = db.findImported(record.source, record.importId)
    if (existing) {
      result.existing++
      if (newer(existing, newestFound)) newestFound = existing
      continue
    }
    const meeting = db.importMeeting(record, now)
    if (!meeting) continue
    result.imported++
    if (newer(meeting, newestAdded)) newestAdded = meeting
  }
  result.firstMeetingId = (newestAdded ?? newestFound)?.id ?? null
  return result
}

/** Imports a Granola CSV export. */
export function importGranolaExport(db: ImportDb, path: string, now?: number): ImportResult {
  return storeImport(db, 'granola', parseGranolaCsv(readTextExport(path)), { now })
}

/** Imports an Otter export: a zip, or a folder of TXT files. */
export function importOtterExport(db: ImportDb, path: string, now?: number): ImportResult {
  const info = statSync(path)
  // Check the size before reading: a multi-gigabyte file picked by mistake should get a clear
  // message, not fill memory first.
  if (!info.isDirectory() && info.size > EXPORT_LIMITS.archiveBytes) {
    throw new ImportError('That zip is larger than any Otter export should be.')
  }
  const { files, skipped } = info.isDirectory() ? readOtterFolder(path) : readOtterZip(new Uint8Array(readFileSync(path)))
  return storeImport(db, 'otter', parseOtterExport(files), { now, skipped })
}
