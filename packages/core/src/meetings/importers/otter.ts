// Otter's TXT exports, one conversation per file, as a zip or a folder. Two layouts occur:
//
//   Ada Lovelace  0:05            0:05
//   Morning, everyone.            Ada Lovelace: Morning, everyone.
//
// (a header line naming the speaker, two or more spaces or a tab, then the time; or a timed
// block whose text starts with "Name: "). A conversation may come with `<name>_summary.txt`,
// whose first lines are its title and date.

import { fingerprint } from './hash'
import { parseClockStamp, parseExportDate, stripControlCharacters, utf8Length } from './text'
import type { ImportSkip, ImportedMeetingRecord, ImportedSegment, ImportedSpeaker, ParsedExport } from './types'

export const OTTER_LIMITS = {
  /** Per file; a transcript this size is already far longer than any meeting. */
  fileBytes: 8 * 1024 * 1024,
  /** Files considered in one export. */
  files: 5000,
} as const

export interface OtterFile {
  /** Path inside the zip or folder, with `/` separators. */
  path: string
  text: string
  /** When the file was last changed, if known: the fallback date for the meeting. */
  modifiedAt: number | null
}

/** "Transcribed by https://otter.ai" and similar lines that Otter adds. */
const OTTER_CREDIT = /^(?:(?:transcribed|generated|summari[sz]ed|exported)\s+by\s+.*otter\.ai\b.*|(?:https?:\/\/)?(?:[a-z0-9-]+\.)*otter\.ai\/?)$/i

export function isOtterCredit(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.length <= 300 && OTTER_CREDIT.test(trimmed)
}

/** `Ada Lovelace  0:05` or `Ada Lovelace\t1:02:03`. */
const NAMED_HEADER = /^(.{1,120}?)(?: {2,}|\t+ *)(\d{1,3}:\d{2}(?::\d{2})?)$/
/** `00:00:01,000 --> 00:00:04,000` in SubRip style. */
const CUE = /^(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[.,]\d{1,3})/
/** "Name: text" at the start of a block. */
const NAME_PREFIX = /^([^:\n]{1,60}?):\s+(\S.*)$/

interface Header {
  speaker: string | null
  startMs: number
  endMs: number | null
}

function readHeader(line: string): Header | null {
  const bare = parseClockStamp(line)
  if (bare !== null) return { speaker: null, startMs: bare, endMs: null }
  const cue = CUE.exec(line)
  if (cue?.[1] && cue[2]) {
    const start = parseClockStamp(cue[1])
    const end = parseClockStamp(cue[2])
    if (start !== null) return { speaker: null, startMs: start, endMs: end }
  }
  const named = NAMED_HEADER.exec(line)
  if (named?.[1] && named[2]) {
    const start = parseClockStamp(named[2])
    if (start !== null) return { speaker: cleanName(named[1]), startMs: start, endMs: null }
  }
  return null
}

function cleanName(name: string): string {
  return name.replace(/\s+/g, ' ').trim()
}

/** A plausible speaker name: not a sentence, not a URL. */
function plausibleName(name: string): boolean {
  return name.length > 0 && name.length <= 60 && !/[.!?]$/.test(name) && !/https?:|www\./i.test(name) && name.split(' ').length <= 6
}

export interface OtterTranscript {
  speakers: ImportedSpeaker[]
  segments: ImportedSegment[]
  /** Whether the file carried times. */
  timed: boolean
  layout: 'named-headers' | 'name-prefix' | 'untimed'
}

/** Reads one Otter transcript file in either layout. */
export function parseOtterTranscript(input: string): OtterTranscript {
  const lines = stripControlCharacters(input.replace(/^﻿/, ''))
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => !isOtterCredit(line))

  interface Block {
    header: Header
    body: string[]
  }
  const blocks: Block[] = []
  const loose: string[][] = [[]]
  let current: Block | null = null
  for (let index = 0; index < lines.length; index++) {
    const line = (lines[index] ?? '').trim()
    // A bare number right before a cue is a SubRip index, not speech.
    if (/^\d+$/.test(line) && CUE.test((lines[index + 1] ?? '').trim())) continue
    const header = line ? readHeader(line) : null
    if (header) {
      current = { header, body: [] }
      blocks.push(current)
    } else if (line) {
      if (current) current.body.push(line)
      else loose.at(-1)?.push(line)
    } else if (!current) {
      loose.push([])
    }
  }

  // Without any times it is plain text: one segment per paragraph.
  if (blocks.length === 0) {
    const segments = loose
      .map((paragraph) => paragraph.join(' ').trim())
      .filter(Boolean)
      .map((text): ImportedSegment => ({ speaker: 'others', startMs: 0, endMs: 0, text }))
    return { speakers: [], segments, timed: false, layout: 'untimed' }
  }

  // A "Name: " prefix only counts as a speaker if every block has one, or the name recurs,
  // so that "Note: …" in a single block is not taken for a person.
  const prefixes = blocks.map((block) => {
    const match = NAME_PREFIX.exec(block.body[0] ?? '')
    const name = match?.[1] ? cleanName(match[1]) : null
    return name && plausibleName(name) ? { name, rest: match?.[2] ?? '' } : null
  })
  const counts = new Map<string, number>()
  for (const prefix of prefixes) if (prefix) counts.set(prefix.name.toLowerCase(), (counts.get(prefix.name.toLowerCase()) ?? 0) + 1)
  const everyBlockNamed = prefixes.every((prefix) => prefix !== null)
  const namedByHeader = blocks.some((block) => block.header.speaker !== null)

  const speakers = new Map<string, ImportedSpeaker>()
  const segments: ImportedSegment[] = []
  blocks.forEach((block, index) => {
    let speaker = block.header.speaker
    const body = [...block.body]
    const prefix = prefixes[index]
    if (!speaker && prefix && (everyBlockNamed || (counts.get(prefix.name.toLowerCase()) ?? 0) >= 2)) {
      speaker = prefix.name
      body[0] = prefix.rest
    }
    const text = body.join(' ').replace(/\s+/g, ' ').trim()
    if (!text) return
    const next = blocks[index + 1]?.header.startMs
    const endMs = block.header.endMs ?? (next !== undefined && next >= block.header.startMs ? next : block.header.startMs)
    const segment: ImportedSegment = { speaker: 'others', startMs: block.header.startMs, endMs, text }
    if (speaker && plausibleName(speaker)) {
      const key = speaker.toLowerCase()
      if (!speakers.has(key)) speakers.set(key, { key, label: speaker, channel: 'others' })
      segment.speakerKey = key
    }
    segments.push(segment)
  })

  // Speech before the first time stamp is kept at the start.
  const leading = loose.flat().join(' ').trim()
  if (leading) segments.unshift({ speaker: 'others', startMs: 0, endMs: segments[0]?.startMs ?? 0, text: leading })

  return { speakers: [...speakers.values()], segments, timed: true, layout: namedByHeader ? 'named-headers' : 'name-prefix' }
}

/** A summary file: title on the first line, the date ("Month D, YYYY") on the next, then the notes. */
export function parseOtterSummary(input: string): { title: string | null; date: number | null; body: string } {
  const lines = stripControlCharacters(input.replace(/^﻿/, '')).replace(/\r\n?/g, '\n').split('\n')
  let index = 0
  const skipBlank = (): void => {
    while (index < lines.length && !(lines[index] ?? '').trim()) index++
  }
  skipBlank()
  let title: string | null = null
  const first = (lines[index] ?? '').trim()
  if (first && parseExportDate(first) === null) {
    title = first
    index++
    skipBlank()
  }
  const date = parseExportDate((lines[index] ?? '').trim())
  if (date !== null) index++
  const body = lines
    .slice(index)
    .filter((line) => !isOtterCredit(line))
    .join('\n')
    .trim()
  return { title, date, body }
}

interface Entry {
  path: string
  /** Folder plus lower-cased stem: a transcript and its summary share it. */
  group: string
  stem: string
  kind: 'transcript' | 'summary'
  /** `_transcript.txt` is preferred over a plain `.txt` with the same stem. */
  suffixed: boolean
  file: OtterFile
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** Files a zip from macOS or a Mac folder carries that are never transcripts. */
export function isJunkPath(path: string): boolean {
  const name = baseName(path)
  return path.startsWith('__MACOSX/') || path.includes('/__MACOSX/') || name.startsWith('._') || name === '.DS_Store' || name === 'Thumbs.db'
}

function classify(file: OtterFile): Entry | null {
  const name = baseName(file.path)
  const lower = name.toLowerCase()
  const extension = lower.endsWith('.txt') ? '.txt' : lower.endsWith('.srt') ? '.srt' : null
  if (!extension) return null
  const stem = name.slice(0, -extension.length)
  const folder = file.path.slice(0, file.path.length - name.length).toLowerCase()
  if (/_summary$/i.test(stem)) {
    if (extension !== '.txt') return null
    const base = stem.slice(0, -'_summary'.length)
    return { path: file.path, group: folder + base.toLowerCase(), stem: base, kind: 'summary', suffixed: true, file }
  }
  const suffixed = /_transcript$/i.test(stem)
  const base = suffixed ? stem.slice(0, -'_transcript'.length) : stem
  return { path: file.path, group: folder + base.toLowerCase(), stem: base, kind: 'transcript', suffixed, file }
}

/**
 * Reads a whole Otter export: groups each transcript with its summary, and turns each into a
 * meeting. Every distinct speaker name becomes a named speaker. The import id is a fingerprint
 * of the file name and its whole text, so the same export imported again (as a zip or as the
 * unpacked folder) is recognised.
 */
export function parseOtterExport(files: readonly OtterFile[]): ParsedExport {
  const skipped: ImportSkip[] = []
  const groups = new Map<string, { transcript?: Entry; summary?: Entry }>()
  for (const file of files.slice(0, OTTER_LIMITS.files)) {
    if (isJunkPath(file.path)) continue
    const entry = classify(file)
    if (!entry) {
      skipped.push({ where: file.path, reason: 'not-a-transcript' })
      continue
    }
    if (utf8Length(file.text) > OTTER_LIMITS.fileBytes) {
      skipped.push({ where: file.path, reason: 'too-large' })
      continue
    }
    const group = groups.get(entry.group) ?? {}
    if (entry.kind === 'summary') {
      if (group.summary) skipped.push({ where: group.summary.path, reason: 'duplicate' })
      group.summary = entry
    } else if (!group.transcript || (entry.suffixed && !group.transcript.suffixed)) {
      if (group.transcript) skipped.push({ where: group.transcript.path, reason: 'duplicate' })
      group.transcript = entry
    } else {
      skipped.push({ where: entry.path, reason: 'duplicate' })
    }
    groups.set(entry.group, group)
  }
  for (const file of files.slice(OTTER_LIMITS.files)) skipped.push({ where: file.path, reason: 'too-large' })

  const meetings: ImportedMeetingRecord[] = []
  for (const { transcript, summary } of groups.values()) {
    const main = transcript ?? summary
    if (!main) continue
    const parsed = transcript ? parseOtterTranscript(transcript.file.text) : null
    const notes = summary ? parseOtterSummary(summary.file.text) : null
    if (!parsed?.segments.length && !notes?.body) {
      skipped.push({ where: main.path, reason: 'empty' })
      continue
    }
    // The whole text, not just its opening: recurring meetings share a file name and often open
    // the same way. It reads the same from the zip and from the unpacked folder.
    const content = (transcript ?? summary)!.file.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    meetings.push({
      source: 'otter',
      importId: fingerprint(`${baseName(main.path).toLowerCase()}\n${content}`),
      title: notes?.title?.trim() || main.stem.replace(/_/g, ' ').trim() || 'Otter conversation',
      startedAt: notes?.date ?? transcript?.file.modifiedAt ?? summary?.file.modifiedAt ?? null,
      summary: notes?.body ?? '',
      userNotes: '',
      speakers: parsed?.speakers ?? [],
      segments: parsed?.segments ?? [],
    })
  }
  return { meetings, skipped }
}
