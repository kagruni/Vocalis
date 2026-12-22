import { unzipSync } from 'fflate'
import {
  ImportError,
  OTTER_LIMITS,
  fingerprint,
  importMeetingFile,
  isJunkPath,
  looksBinary,
  parseGranolaCsv,
  parseOtterExport,
  type ImportResult,
  type ImportSkip,
  type ImportedMeetingRecord,
  type OtterFile,
  type ParsedExport,
} from '@undertone/core/meetings'
import { utf8Decode } from '@undertone/core/speakers'
import type { Meeting, MeetingImportSource } from '@undertone/core/types'
import type { MeetingStore } from '../db/meetings'

// Importing meetings picked with the document picker: a transcript or notes file (.vtt, .srt,
// .txt, .md), a Granola CSV export, or an Otter export (its zip, or the TXT files from it). The
// parsers are the shared ones in `@undertone/core/meetings`; this reads the bytes and stores the
// result, as the desktop app's import service does.

export type ImportStore = Pick<MeetingStore, 'importMeeting' | 'findImported'>

/** A file the user picked, read into memory. */
export interface PickedFile {
  name: string
  bytes: Uint8Array
  /** When the file was last changed, as the picker or the file system says. */
  modifiedAt?: number | null
  /** Too large to read, so `bytes` is empty: reported as skipped (see {@link checkPickedSizes}). */
  tooLarge?: boolean
}

export type ImportKind = 'file' | 'granola' | 'otter'

/** Hard limits on what one import reads, whatever the export claims. Phones have less memory than desktops. */
export const IMPORT_LIMITS = {
  /** A single transcript or notes file. */
  fileBytes: 16 * 1024 * 1024,
  csvBytes: 64 * 1024 * 1024,
  archiveBytes: 100 * 1024 * 1024,
  /** Total unpacked size of the transcript files taken from one zip. */
  inflatedBytes: 200 * 1024 * 1024,
  entries: 20_000,
  /** Everything read from the files picked for one import, together. */
  pickedBytes: 100 * 1024 * 1024,
} as const

/** The largest a picked file of this kind may be. */
export function pickedFileLimit(kind: ImportKind, name: string): number {
  switch (kind) {
    case 'file':
      return IMPORT_LIMITS.fileBytes
    case 'granola':
      return IMPORT_LIMITS.csvBytes
    case 'otter':
      return /\.zip$/i.test(name) ? IMPORT_LIMITS.archiveBytes : OTTER_LIMITS.fileBytes
  }
}

/**
 * What to do with each picked file, from the size the picker reports, before anything is read
 * into memory: `read` it, or leave it as `too-large` (reported as skipped). A Granola CSV or an
 * Otter zip over its limit is the whole export, so the import is refused, as it is when the files
 * to read add up to more than one import takes.
 */
export function checkPickedSizes(kind: ImportKind, files: readonly { name: string; size: number | null }[]): ('read' | 'too-large')[] {
  let total = 0
  const plan = files.map((file) => {
    const size = file.size ?? 0
    if (size <= pickedFileLimit(kind, file.name)) {
      total += size
      return 'read' as const
    }
    if (kind === 'granola') throw new ImportError(`“${file.name}” is larger than any Granola export should be.`)
    if (kind === 'otter' && /\.zip$/i.test(file.name)) throw new ImportError(`“${file.name}” is larger than any Otter export should be.`)
    return 'too-large' as const
  })
  if (total > IMPORT_LIMITS.pickedBytes) throw new ImportError('Those files add up to more than one import can take. Pick fewer at a time.')
  return plan
}

const TRANSCRIPT_FILE = /\.(txt|srt)$/i

/** Text from a file's bytes, without a byte-order mark. Decoded by hand: not every engine has `TextDecoder`. */
export function decodeText(bytes: Uint8Array): string {
  return utf8Decode(bytes).replace(/^﻿/, '')
}

/** Which kind of import picked files look like, from their names. */
export function guessImportKind(names: readonly string[]): ImportKind {
  if (names.some((name) => /\.zip$/i.test(name))) return 'otter'
  if (names.some((name) => /\.csv$/i.test(name))) return 'granola'
  return 'file'
}

/** Imports what the user picked as `kind`. Meetings already imported from the same export are left as they are. */
export async function importPicked(kind: ImportKind, files: readonly PickedFile[], store: ImportStore, now: number = Date.now()): Promise<ImportResult> {
  if (files.length === 0) throw new ImportError('No file was picked.')
  switch (kind) {
    case 'file':
      return importTranscriptFiles(files, store, now)
    case 'granola': {
      const csv = files.find((file) => /\.csv$/i.test(file.name)) ?? files[0]!
      if (csv.tooLarge || csv.bytes.byteLength > IMPORT_LIMITS.csvBytes) throw new ImportError('That file is larger than any Granola export should be.')
      const text = decodeText(csv.bytes)
      if (looksBinary(text)) throw new ImportError('That file is not a Granola CSV export.')
      return storeImport(store, 'granola', parseGranolaCsv(text), { now })
    }
    case 'otter': {
      const zip = files.find((file) => /\.zip$/i.test(file.name))
      if (zip?.tooLarge) throw new ImportError('That zip is larger than any Otter export should be.')
      const { files: transcripts, skipped } = zip ? readOtterZip(zip.bytes) : otterTextFiles(files)
      return storeImport(store, 'otter', parseOtterExport(transcripts), { now, skipped })
    }
  }
}

/**
 * Transcript or notes files, one meeting each. The same file imported again finds the meeting it
 * made the first time instead of adding another; a file that cannot be used is reported.
 */
async function importTranscriptFiles(files: readonly PickedFile[], store: ImportStore, now: number): Promise<ImportResult> {
  const result: ImportResult = { source: 'file', imported: 0, existing: 0, skipped: [], firstMeetingId: null }
  let newest: Meeting | null = null
  for (const file of files) {
    if (file.tooLarge || file.bytes.byteLength > IMPORT_LIMITS.fileBytes) {
      result.skipped.push({ where: file.name, reason: 'too-large' })
      continue
    }
    const contents = decodeText(file.bytes)
    if (looksBinary(contents)) {
      result.skipped.push({ where: file.name, reason: 'unreadable' })
      continue
    }
    const imported = importMeetingFile(file.name, contents)
    if (!imported.summary && imported.segments.length === 0) {
      result.skipped.push({ where: file.name, reason: 'empty' })
      continue
    }
    const startedAt = file.modifiedAt ?? now
    const record: ImportedMeetingRecord = {
      source: 'file',
      importId: fingerprint(`${file.name}\n${contents}`),
      title: file.name.replace(/\.[^.]+$/, ''),
      startedAt,
      summary: imported.summary,
      userNotes: '',
      speakers: imported.speakers,
      segments: imported.segments,
    }
    const existing = await store.findImported(record.source, record.importId)
    const meeting = existing ?? (await store.importMeeting(record, startedAt))
    if (!meeting) continue
    if (existing) result.existing++
    else result.imported++
    if (!newest || meeting.startedAt >= newest.startedAt) newest = meeting
  }
  result.firstMeetingId = newest?.id ?? null
  return result
}

/** Stores every meeting read from an export; the newest one added (or found) is opened afterwards. */
export async function storeImport(
  store: ImportStore,
  source: MeetingImportSource,
  parsed: ParsedExport,
  options: { now?: number; skipped?: ImportSkip[] } = {},
): Promise<ImportResult> {
  const now = options.now ?? Date.now()
  const result: ImportResult = { source, imported: 0, existing: 0, skipped: [...(options.skipped ?? []), ...parsed.skipped], firstMeetingId: null }
  let newestAdded: Meeting | null = null
  let newestFound: Meeting | null = null
  const newer = (meeting: Meeting, than: Meeting | null): boolean => !than || meeting.startedAt > than.startedAt
  for (const record of parsed.meetings) {
    const existing = await store.findImported(record.source, record.importId)
    if (existing) {
      result.existing++
      if (newer(existing, newestFound)) newestFound = existing
      continue
    }
    const meeting = await store.importMeeting(record, now)
    if (!meeting) continue
    result.imported++
    if (newer(meeting, newestAdded)) newestAdded = meeting
  }
  result.firstMeetingId = (newestAdded ?? newestFound)?.id ?? null
  return result
}

/** Otter TXT files picked one by one (an unzipped export). */
function otterTextFiles(files: readonly PickedFile[]): { files: OtterFile[]; skipped: ImportSkip[] } {
  const out: OtterFile[] = []
  const skipped: ImportSkip[] = []
  for (const file of files.slice(0, IMPORT_LIMITS.entries)) {
    if (!TRANSCRIPT_FILE.test(file.name)) {
      skipped.push({ where: file.name, reason: 'not-a-transcript' })
      continue
    }
    if (file.tooLarge || file.bytes.byteLength > OTTER_LIMITS.fileBytes) {
      skipped.push({ where: file.name, reason: 'too-large' })
      continue
    }
    const text = decodeText(file.bytes)
    if (looksBinary(text)) {
      skipped.push({ where: file.name, reason: 'unreadable' })
      continue
    }
    out.push({ path: file.name, text, modifiedAt: file.modifiedAt ?? null })
  }
  return { files: out, skipped }
}

/** The transcript files inside an Otter zip, with anything too large reported rather than read. */
export function readOtterZip(bytes: Uint8Array): { files: OtterFile[]; skipped: ImportSkip[] } {
  if (bytes.byteLength > IMPORT_LIMITS.archiveBytes) throw new ImportError('That zip is larger than any Otter export should be.')
  const skipped: ImportSkip[] = []
  let entries = 0
  let inflated = 0
  let unpacked: Record<string, Uint8Array>
  try {
    unpacked = unzipSync(bytes, {
      filter: (file) => {
        entries++
        if (entries > IMPORT_LIMITS.entries) throw new ImportError('That zip holds more files than an Otter export would.')
        if (file.name.endsWith('/') || isJunkPath(file.name)) return false
        if (!TRANSCRIPT_FILE.test(file.name)) {
          skipped.push({ where: file.name, reason: 'not-a-transcript' })
          return false
        }
        if (file.originalSize > OTTER_LIMITS.fileBytes) {
          skipped.push({ where: file.name, reason: 'too-large' })
          return false
        }
        inflated += file.originalSize
        if (inflated > IMPORT_LIMITS.inflatedBytes) throw new ImportError('That zip unpacks to more than an Otter export would.')
        return true
      },
    })
  } catch (error) {
    if (error instanceof ImportError) throw error
    throw new ImportError('That file could not be opened as a zip.')
  }
  const times = zipModifiedTimes(bytes)
  const files: OtterFile[] = []
  for (const [name, data] of Object.entries(unpacked)) {
    const text = decodeText(data)
    if (looksBinary(text)) {
      skipped.push({ where: name, reason: 'unreadable' })
      continue
    }
    files.push({ path: name, text, modifiedAt: times.get(name) ?? null })
  }
  return { files, skipped }
}

/**
 * When each entry of a zip was last changed, from its central directory (MS-DOS date and time,
 * local). fflate does not report this, and Otter's text files carry no date of their own.
 */
export function zipModifiedTimes(bytes: Uint8Array): Map<string, number> {
  const times = new Map<string, number>()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // The end-of-central-directory record sits in the last 64 KiB + 22 bytes.
  let end = -1
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      end = offset
      break
    }
  }
  if (end === -1) return times
  const count = view.getUint16(end + 10, true)
  let offset = view.getUint32(end + 16, true)
  for (let index = 0; index < count && offset + 46 <= bytes.length; index++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break
    const time = view.getUint16(offset + 12, true)
    const date = view.getUint16(offset + 14, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const name = utf8Decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    const when = new Date(1980 + (date >> 9), ((date >> 5) & 0x0f) - 1, date & 0x1f, time >> 11, (time >> 5) & 0x3f, (time & 0x1f) * 2).getTime()
    if (Number.isFinite(when)) times.set(name, when)
    offset += 46 + nameLength + extraLength + commentLength
  }
  return times
}
