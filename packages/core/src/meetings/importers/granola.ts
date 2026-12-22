// Granola's CSV export (Settings → Profile → Generate CSV): one row per meeting with
// document_id, document_title, workspace_name, document_created, summary, notes, transcript.

import { CsvError, readCsv } from './csv'
import { parseClockStamp, parseExportDate, stripControlCharacters, utf8Length } from './text'
import { ImportError, type ImportSkip, type ImportedMeetingRecord, type ImportedSegment, type ParsedExport } from './types'

export const GRANOLA_LIMITS = {
  /** Rows past this mean the file is not what we think it is; the import stops. */
  rows: 5000,
  summaryBytes: 256 * 1024,
  notesBytes: 2 * 1024 * 1024,
  transcriptBytes: 8 * 1024 * 1024,
} as const

const COLUMNS = {
  id: 'document_id',
  title: 'document_title',
  workspace: 'workspace_name',
  created: 'document_created',
  summary: 'summary',
  notes: 'notes',
  transcript: 'transcript',
} as const
type Column = keyof typeof COLUMNS

const normaliseHeader = (header: string): string => header.replace(/^﻿/, '').trim().toLowerCase()

/**
 * Lines Granola appends to exported notes that point back to its own web app, e.g.
 * "Chat with meeting transcript: https://notes.granola.ai/d/…".
 */
const GRANOLA_LINK = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*granola\.(?:ai|so)\b/i

/** Drops the Granola link footer (and a rule or blank lines before it) from the end of a note. */
export function stripGranolaFooter(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let end = lines.length
  const blank = (line: string): boolean => line.trim() === ''
  while (end > 0 && blank(lines[end - 1] ?? '')) end--
  let removed = false
  while (end > 0) {
    const line = (lines[end - 1] ?? '').trim()
    if (line.length <= 300 && GRANOLA_LINK.test(line)) {
      end--
      removed = true
    } else if (removed && (blank(line) || /^(?:-{3,}|_{3,}|\*{3,})$/.test(line))) {
      end--
    } else break
  }
  return lines.slice(0, end).join('\n').trim()
}

/** "Me: …" and "Them: …" are how the speaker's side is marked, when it is. */
const SIDE = /^(me|you|them|others|other)\s*:\s+(.*)$/i
const STAMPED = /^\[?\(?(\d{1,3}:\d{2}(?::\d{2})?)\)?\]?\s*[-–:]?\s*(.*)$/

/**
 * The transcript cell, one utterance per line. Granola does not say who spoke, so everything is
 * attributed to the other side unless a line is marked "Me:"; a leading clock stamp is kept.
 */
export function parseGranolaTranscript(text: string): ImportedSegment[] {
  const segments: ImportedSegment[] = []
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = raw.trim()
    if (!line) continue
    let startMs = segments.at(-1)?.startMs ?? 0
    const stamped = STAMPED.exec(line)
    const stamp = stamped?.[1] ? parseClockStamp(stamped[1]) : null
    if (stamped && stamp !== null) {
      startMs = stamp
      line = (stamped[2] ?? '').trim()
    }
    let speaker: ImportedSegment['speaker'] = 'others'
    const side = SIDE.exec(line)
    if (side) {
      speaker = /^(me|you)$/i.test(side[1] ?? '') ? 'me' : 'others'
      line = (side[2] ?? '').trim()
    }
    if (line) segments.push({ speaker, startMs, endMs: startMs, text: line })
  }
  return segments
}

/**
 * Reads a Granola CSV export. Rows without an id or a readable date, or with a cell over its
 * size cap, are skipped and reported. A repeated id keeps the last row. Throws
 * {@link ImportError} when the file is not a Granola export or has too many rows.
 */
export function parseGranolaCsv(text: string): ParsedExport {
  if (!text.trim()) throw new ImportError('That file is empty.')
  const byId = new Map<string, ImportedMeetingRecord>()
  const skipped: ImportSkip[] = []
  let indices: Partial<Record<Column, number>> | null = null
  let rows = 0

  try {
    for (const record of readCsv(text, { maxFieldChars: GRANOLA_LIMITS.transcriptBytes * 2 })) {
      if (!indices) {
        const headers = record.fields.map(normaliseHeader)
        indices = {}
        for (const [column, name] of Object.entries(COLUMNS) as [Column, string][]) {
          const position = headers.indexOf(name)
          if (position !== -1) indices[column] = position
        }
        if (indices.id === undefined || indices.created === undefined) {
          throw new ImportError('This does not look like a Granola export: it has no document_id or document_created column.')
        }
        continue
      }
      rows++
      if (rows > GRANOLA_LIMITS.rows) {
        throw new ImportError(`This export has more than ${GRANOLA_LIMITS.rows} meetings, which is more than can be imported at once.`)
      }
      const where = `row ${record.line}`
      const cell = (column: Column): string => {
        const position = indices?.[column]
        return position === undefined ? '' : stripControlCharacters(record.fields[position] ?? '')
      }

      const id = cell('id').trim()
      if (!id) {
        skipped.push({ where, reason: 'no-id' })
        continue
      }
      const startedAt = parseExportDate(cell('created'))
      if (startedAt === null) {
        skipped.push({ where, reason: 'no-date' })
        continue
      }
      const summary = cell('summary')
      const notes = cell('notes')
      const transcript = cell('transcript')
      if (
        utf8Length(summary) > GRANOLA_LIMITS.summaryBytes ||
        utf8Length(notes) > GRANOLA_LIMITS.notesBytes ||
        utf8Length(transcript) > GRANOLA_LIMITS.transcriptBytes
      ) {
        skipped.push({ where, reason: 'too-large' })
        continue
      }

      if (byId.has(id)) skipped.push({ where, reason: 'duplicate' })
      byId.delete(id) // so the kept row moves to where it last appeared
      byId.set(id, {
        source: 'granola',
        importId: id,
        title: cell('title').trim() || 'Untitled meeting',
        startedAt,
        summary: stripGranolaFooter(summary),
        userNotes: stripGranolaFooter(notes),
        speakers: [],
        segments: parseGranolaTranscript(transcript),
      })
    }
  } catch (error) {
    // A broken record part-way through (say, a quote that never closes) loses what follows it,
    // but the meetings before it are fine: import those and report the rest as unreadable.
    if (error instanceof CsvError && indices && rows > 0) {
      skipped.push({ where: `line ${error.line} onwards`, reason: 'unreadable' })
      return { meetings: [...byId.values()], skipped }
    }
    if (error instanceof CsvError) {
      throw new ImportError(
        error.message.includes('larger')
          ? `A cell near line ${error.line} is larger than any Granola export should have.`
          : `The file could not be read as CSV (near line ${error.line}).`,
      )
    }
    throw error
  }
  if (!indices) throw new ImportError('That file is empty.')
  return { meetings: [...byId.values()], skipped }
}
