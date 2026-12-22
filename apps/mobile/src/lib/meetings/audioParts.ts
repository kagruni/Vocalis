import { SAMPLE_RATE, toInt16 } from '@undertone/core/audio'
import type { Gap } from './timeline'

// The folder the native recorder writes for each meeting (`MeetingCapture.swift` in
// UndertoneKit, `MeetingParts.kt` in undertone-meeting): one-minute raw PCM files
// `part-00000.pcm`, … and a `capture.json` manifest. Read here to finish meetings a crash or a
// killed app cut short, and to transcribe a meeting again. The app adds `untranscribed.json`:
// the stretches of audio whose transcription failed, which keep the folder until they succeed;
// and `speakers.json` while the voices are still to be told apart from the recording.

export const MANIFEST_NAME = 'capture.json'
export const UNTRANSCRIBED_NAME = 'untranscribed.json'
/** Present while the meeting's voices are still to be told apart, which keeps the audio. */
export const SPEAKERS_PENDING_NAME = 'speakers.json'
const PART_NAME = /^part-\d{5,}\.pcm$/
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000

/** `capture.json`, as the native recorders write it. */
export interface CaptureManifest {
  version: number
  meetingId: string
  title: string
  sampleRate: number
  startedAt: number
  state: 'recording' | 'paused' | 'stopped'
  /** As of the last write; the part files' sizes are the truth after a crash. */
  recordedMs: number
  partMs: number
  gaps: Gap[]
  pausedReason?: string | null
  pausedAt?: number | null
}

export function parseManifest(json: string): CaptureManifest | null {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Record<string, unknown>
  const number = (key: string): number => (typeof value[key] === 'number' && Number.isFinite(value[key]) ? (value[key] as number) : 0)
  if (typeof value.meetingId !== 'string' || !value.meetingId) return null
  const gaps = Array.isArray(value.gaps)
    ? value.gaps.flatMap((gap): Gap[] => {
        if (typeof gap !== 'object' || gap === null) return []
        const { atMs, gapMs, reason } = gap as Record<string, unknown>
        if (typeof atMs !== 'number' || typeof gapMs !== 'number') return []
        return [{ atMs, gapMs, reason: typeof reason === 'string' ? reason : null }]
      })
    : []
  const state = value.state === 'paused' || value.state === 'stopped' ? value.state : 'recording'
  return {
    version: number('version'),
    meetingId: value.meetingId,
    title: typeof value.title === 'string' ? value.title : '',
    sampleRate: number('sampleRate') || SAMPLE_RATE,
    startedAt: number('startedAt'),
    state,
    recordedMs: number('recordedMs'),
    partMs: number('partMs') || 60_000,
    gaps,
    pausedReason: typeof value.pausedReason === 'string' ? value.pausedReason : null,
    pausedAt: typeof value.pausedAt === 'number' ? value.pausedAt : null,
  }
}

/** Audio whose transcription failed, in recorded time (pauses not counted). */
export interface UntranscribedSpan {
  startMs: number
  endMs: number
  error: string
}

export function parseUntranscribed(json: string): UntranscribedSpan[] {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return []
  }
  const spans = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).spans : null
  if (!Array.isArray(spans)) return []
  return spans.flatMap((span): UntranscribedSpan[] => {
    if (typeof span !== 'object' || span === null) return []
    const { startMs, endMs, error } = span as Record<string, unknown>
    if (typeof startMs !== 'number' || typeof endMs !== 'number' || !(endMs > startMs)) return []
    return [{ startMs, endMs, error: typeof error === 'string' ? error : 'the transcription failed' }]
  })
}

/** The few file operations reading a meeting folder needs; expo-file-system in the app, node:fs in tests. */
export interface PartFileSystem {
  /** Names of the meeting folders. */
  meetings(): Promise<string[]>
  /** Names of the files in one meeting's folder; empty when it does not exist. */
  files(meetingId: string): Promise<string[]>
  size(meetingId: string, name: string): Promise<number>
  /** `length` bytes from `offset`, or to the end. */
  read(meetingId: string, name: string, offset: number, length?: number): Promise<Uint8Array>
  readText(meetingId: string, name: string): Promise<string | null>
  /** Writes a small file into the meeting's folder (made if missing); `null` deletes it. */
  writeText(meetingId: string, name: string, text: string | null): Promise<void>
  remove(meetingId: string): Promise<void>
}

/** A meeting's recorded audio on disk. */
export class MeetingAudioFiles {
  constructor(private readonly fs: PartFileSystem) {}

  /** Meetings with a folder of audio. */
  list(): Promise<string[]> {
    return this.fs.meetings()
  }

  async manifest(meetingId: string): Promise<CaptureManifest | null> {
    const json = await this.fs.readText(meetingId, MANIFEST_NAME).catch(() => null)
    return json === null ? null : parseManifest(json)
  }

  /** Audio of this meeting that still has to be transcribed. */
  async untranscribed(meetingId: string): Promise<UntranscribedSpan[]> {
    const json = await this.fs.readText(meetingId, UNTRANSCRIBED_NAME).catch(() => null)
    return json === null ? [] : parseUntranscribed(json)
  }

  /** Replaces the list of audio still to be transcribed; an empty list removes the file. */
  async setUntranscribed(meetingId: string, spans: readonly UntranscribedSpan[]): Promise<void> {
    if (spans.length === 0) {
      // Nothing to forget when the folder is already gone.
      if ((await this.fs.files(meetingId).catch((): string[] => [])).includes(UNTRANSCRIBED_NAME)) await this.fs.writeText(meetingId, UNTRANSCRIBED_NAME, null)
      return
    }
    const sorted = [...spans].sort((a, b) => a.startMs - b.startMs)
    await this.fs.writeText(meetingId, UNTRANSCRIBED_NAME, JSON.stringify({ version: 1, spans: sorted }))
  }

  /** Whether the voices are still to be told apart from this recording (which keeps it). */
  async speakersPending(meetingId: string): Promise<boolean> {
    return (await this.fs.files(meetingId).catch((): string[] => [])).includes(SPEAKERS_PENDING_NAME)
  }

  async setSpeakersPending(meetingId: string, pending: boolean): Promise<void> {
    if (pending) {
      await this.fs.writeText(meetingId, SPEAKERS_PENDING_NAME, JSON.stringify({ version: 1 }))
      return
    }
    if (await this.speakersPending(meetingId)) await this.fs.writeText(meetingId, SPEAKERS_PENDING_NAME, null)
  }

  private async parts(meetingId: string): Promise<{ name: string; bytes: number }[]> {
    const names = (await this.fs.files(meetingId).catch(() => [])).filter((name) => PART_NAME.test(name)).sort()
    return Promise.all(names.map(async (name) => ({ name, bytes: await this.fs.size(meetingId, name) })))
  }

  /** How many bytes of audio the meeting's folder holds. */
  async audioBytes(meetingId: string): Promise<number> {
    return (await this.parts(meetingId)).reduce((sum, part) => sum + part.bytes, 0)
  }

  /** How much audio is on disk, from the files themselves. */
  async recordedMs(meetingId: string): Promise<number> {
    const parts = await this.parts(meetingId)
    const bytes = parts.reduce((sum, part) => sum + part.bytes - (part.bytes % 2), 0)
    return Math.floor(bytes / BYTES_PER_MS)
  }

  /**
   * The recorded audio from `fromMs` on, a few seconds at a time, in order. A part cut short
   * by a crash is read up to its last whole sample.
   */
  /** The recorded audio from `startMs` to `endMs` (less if the files end sooner). */
  async readSpan(meetingId: string, startMs: number, endMs: number): Promise<Int16Array> {
    const want = Math.max(0, Math.floor((endMs - startMs) * BYTES_PER_MS) >> 1)
    const out = new Int16Array(want)
    let filled = 0
    for await (const pcm of this.read(meetingId, startMs)) {
      const take = Math.min(pcm.length, want - filled)
      out.set(pcm.subarray(0, take), filled)
      filled += take
      if (filled >= want) break
    }
    return out.subarray(0, filled)
  }

  async *read(meetingId: string, fromMs = 0, pieceMs = 10_000): AsyncGenerator<Int16Array> {
    let skip = Math.max(0, Math.floor(fromMs * BYTES_PER_MS))
    skip -= skip % 2
    const pieceBytes = Math.max(2, Math.floor(pieceMs * BYTES_PER_MS) & ~1)
    for (const part of await this.parts(meetingId)) {
      const usable = part.bytes - (part.bytes % 2)
      if (skip >= usable) {
        skip -= usable
        continue
      }
      for (let offset = skip; offset < usable; offset += pieceBytes) {
        const bytes = await this.fs.read(meetingId, part.name, offset, Math.min(pieceBytes, usable - offset))
        if (bytes.length >= 2) yield toInt16(bytes.subarray(0, bytes.length - (bytes.length % 2)))
      }
      skip = 0
    }
  }

  remove(meetingId: string): Promise<void> {
    return this.fs.remove(meetingId)
  }
}
