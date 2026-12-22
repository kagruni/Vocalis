import type { ImportedSegment, ImportedSpeaker } from './importers/types'

export interface ImportedMeeting {
  /** Ready-made notes, when the file was a notes document rather than a transcript. */
  summary: string
  segments: ImportedSegment[]
  /** Voices the file names (WebVTT `<v Name>` tags); their segments carry a `speakerKey`. */
  speakers: ImportedSpeaker[]
}

function parseClock(value: string): number {
  const parts = value.trim().replace(',', '.').split(':').map(Number)
  const [hours, minutes, seconds] = parts.length === 3 ? parts : [0, ...parts]
  return Math.round(((hours ?? 0) * 3600 + (minutes ?? 0) * 60 + (seconds ?? 0)) * 1000)
}

const CUE = /(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})/

/** `<v Ada Lovelace>` or `<v.loud Ada>` is how WebVTT names a speaker. */
const VOICE = /<v(?:\.[^\s>]+)*\s+([^>]+)>/

/** Subtitle formats (WebVTT, SubRip): timed cues, optionally tagged with the speaker's name. */
function parseCues(text: string): Pick<ImportedMeeting, 'segments' | 'speakers'> {
  const segments: ImportedSegment[] = []
  const speakers = new Map<string, ImportedSpeaker>()
  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const cueLine = lines.findIndex((line) => CUE.test(line))
    const match = cueLine === -1 ? null : CUE.exec(lines[cueLine] ?? '')
    if (!match?.[1] || !match[2]) continue
    const raw = lines.slice(cueLine + 1).join(' ')
    const name = VOICE.exec(raw)?.[1]?.replace(/\s+/g, ' ').trim() ?? ''
    const spoken = raw
      .replace(new RegExp(VOICE.source, 'g'), ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!spoken) continue
    const key = name.toLowerCase()
    if (name && !speakers.has(key)) speakers.set(key, { key, label: name, channel: 'others' })
    segments.push({
      speaker: 'others',
      startMs: parseClock(match[1]),
      endMs: parseClock(match[2]),
      text: spoken,
      ...(name ? { speakerKey: key } : {}),
    })
  }
  return { segments, speakers: [...speakers.values()] }
}

/** Plain text: one segment per paragraph, with a leading `[12:34]` used as its time when present. */
function parseParagraphs(text: string): ImportedSegment[] {
  const segments: ImportedSegment[] = []
  for (const paragraph of text.replace(/\r/g, '').split(/\n+/)) {
    const stamped = /^\s*[[(]?(\d{1,2}:\d{2}(?::\d{2})?)[\])]?\s*[-–:]?\s*(.+)$/.exec(paragraph)
    const startMs = stamped?.[1] ? parseClock(stamped[1]) : (segments.at(-1)?.endMs ?? 0)
    const spoken = (stamped?.[2] ?? paragraph).trim()
    if (spoken) segments.push({ speaker: 'others', startMs, endMs: startMs, text: spoken })
  }
  return segments
}

/**
 * Turns an exported file into a meeting. Subtitles and plain text are read as transcripts;
 * Markdown is taken to be notes someone already wrote.
 */
export function importMeetingFile(fileName: string, contents: string): ImportedMeeting {
  const extension = fileName.toLowerCase().split('.').pop() ?? ''
  if (extension === 'vtt' || extension === 'srt' || CUE.test(contents)) {
    return { summary: '', ...parseCues(contents) }
  }
  if (extension === 'md' || extension === 'markdown') {
    return { summary: contents.trim(), segments: [], speakers: [] }
  }
  return { summary: '', segments: parseParagraphs(contents), speakers: [] }
}
