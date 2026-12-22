import { closeSync, createWriteStream, existsSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync, type WriteStream } from 'node:fs'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { MEETING_AUDIO_PART_MS, MEETING_AUDIO_RECORDED_PART_MS, audioKeptUntil, pcmSpoolKeptUntil } from '@undertone/core/meetings'
import { SAMPLE_RATE } from '@undertone/core/audio'
import type { AudioRetention, Meeting, Speaker } from '@undertone/core/types'

/** Meeting ids are UUIDs; anything else must never become part of a path. */
const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/
const CHANNELS: readonly Speaker[] = ['me', 'others']
/** Far more parts than a meeting (capped at four hours) can produce. */
const MAX_PART = 999
/** Says how long each part of a meeting's audio is. Folders without it hold thirty-minute parts. */
const PARTS_FILE = 'parts.json'

/** One kept compressed file. */
export interface StoredPart {
  file: string
  part: number
  /** Where the part starts in the meeting. */
  offsetMs: number
  /** How long a full part is; the last one is usually shorter. */
  partMs: number
  bytes: number
}

export interface AudioSweepResult {
  /** Meetings whose whole audio folder was removed. */
  removedMeetings: string[]
  /** Raw spools removed while the compressed audio was kept. */
  removedSpools: number
}

/**
 * Keeps each meeting's recorded audio in `<root>/<meeting id>/`:
 * - `<channel>-<part>.webm`: Opus in WebM, one file per part, as the capture window recorded it;
 * - `parts.json`: how long each part is (20 minutes now; folders from before it hold 30-minute
 *   parts);
 * - `<channel>.pcm`: the raw 16 kHz mono 16-bit audio used for transcription, kept briefly for
 *   later processing.
 *
 * No Electron here: the root folder and the clock are passed in, so it can be tested directly.
 */
export class MeetingAudioStore {
  private readonly writers = new Map<string, { meetingId: string; stream: WriteStream }>()

  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}

  folder(meetingId: string): string {
    if (!SAFE_ID.test(meetingId)) throw new Error('Invalid meeting id')
    return join(this.root, meetingId)
  }

  appendCompressed(meetingId: string, channel: Speaker, part: number, bytes: Uint8Array, partMs = MEETING_AUDIO_RECORDED_PART_MS): void {
    if (!CHANNELS.includes(channel) || !Number.isInteger(part) || part < 0 || part > MAX_PART) return
    if (bytes.byteLength === 0) return
    this.notePartLength(meetingId, partMs)
    this.write(meetingId, `${channel}-${part}.webm`, bytes)
  }

  /** How long each part of a meeting's audio is. */
  partLength(meetingId: string): number {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(this.folder(meetingId), PARTS_FILE), 'utf8'))
      const partMs = (parsed as { partMs?: unknown })?.partMs
      if (typeof partMs === 'number' && Number.isInteger(partMs) && partMs >= 60_000 && partMs <= 4 * 60 * 60_000) return partMs
    } catch {
      // Missing or unreadable: written before part lengths were recorded.
    }
    return MEETING_AUDIO_PART_MS
  }

  appendPcm(meetingId: string, channel: Speaker, pcm: Int16Array): void {
    if (!CHANNELS.includes(channel) || pcm.length === 0) return
    this.write(meetingId, `${channel}.pcm`, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength))
  }

  /** Closes a meeting's open files. Resolves once everything written so far is on disk. */
  async finish(meetingId: string): Promise<void> {
    const closing: Promise<void>[] = []
    for (const [path, writer] of this.writers) {
      if (writer.meetingId !== meetingId) continue
      this.writers.delete(path)
      closing.push(new Promise<void>((resolve) => writer.stream.end(() => resolve())))
    }
    await Promise.all(closing)
  }

  /** How much audio is stored for a meeting; `null` when there is none. */
  size(meetingId: string): number | null {
    const folder = this.folder(meetingId)
    if (!existsSync(folder)) return null
    let bytes = 0
    let files = 0
    for (const name of readdirSync(folder)) {
      if (name === PARTS_FILE) continue
      try {
        bytes += statSync(join(folder, name)).size
        files++
      } catch {
        // Removed while we looked.
      }
    }
    return files > 0 ? bytes : null
  }

  /**
   * A channel's compressed parts in order, with where each starts in the meeting. Empty when
   * none were kept (or they were deleted).
   */
  parts(meetingId: string, channel: Speaker): StoredPart[] {
    const folder = this.folder(meetingId)
    if (!existsSync(folder)) return []
    const pattern = new RegExp(`^${channel}-(\\d{1,3})\\.webm$`)
    const partMs = this.partLength(meetingId)
    const found: StoredPart[] = []
    for (const name of readdirSync(folder)) {
      const part = Number(pattern.exec(name)?.[1] ?? Number.NaN)
      if (!Number.isInteger(part)) continue
      let bytes = 0
      try {
        bytes = statSync(join(folder, name)).size
      } catch {
        continue
      }
      if (bytes > 0) found.push({ file: join(folder, name), part, offsetMs: part * partMs, partMs, bytes })
    }
    return found.sort((a, b) => a.part - b.part)
  }

  /** Whether the raw spool of a channel is still there. */
  hasSpool(meetingId: string, channel: Speaker): boolean {
    return existsSync(join(this.folder(meetingId), `${channel}.pcm`))
  }

  /**
   * Raw 16 kHz audio of a channel between two meeting times, read from the spool; `null` when
   * the spool is gone or the span is outside it.
   */
  readPcm(meetingId: string, channel: Speaker, startMs: number, endMs: number): Int16Array | null {
    const path = join(this.folder(meetingId), `${channel}.pcm`)
    if (!existsSync(path) || endMs <= startMs) return null
    const size = statSync(path).size
    const first = Math.max(0, Math.floor((startMs * SAMPLE_RATE) / 1000)) * 2
    const last = Math.min(size - (size % 2), Math.floor((endMs * SAMPLE_RATE) / 1000) * 2)
    if (last <= first) return null
    const bytes = new Uint8Array(last - first)
    const fd = openSync(path, 'r')
    try {
      readSync(fd, bytes, 0, bytes.length, first)
    } finally {
      closeSync(fd)
    }
    return new Int16Array(bytes.buffer, 0, bytes.length / 2)
  }

  /** Deletes the raw spools once they have served their purpose; the compressed audio stays. */
  async removeSpools(meetingId: string): Promise<void> {
    const folder = this.folder(meetingId)
    if (!existsSync(folder)) return
    for (const name of readdirSync(folder)) {
      if (!name.endsWith('.pcm')) continue
      await this.finish(meetingId)
      rmSync(join(folder, name), { force: true })
    }
  }

  /** Deletes all of a meeting's audio, e.g. when the meeting is deleted. */
  async remove(meetingId: string): Promise<void> {
    await this.finish(meetingId)
    rmSync(this.folder(meetingId), { recursive: true, force: true })
  }

  /**
   * Applies the retention setting to everything stored: removes audio past its date, raw spools
   * past theirs, and folders whose meeting no longer exists. The meeting being recorded is left
   * alone.
   */
  async sweep(
    meeting: (id: string) => Pick<Meeting, 'startedAt' | 'endedAt'> | null,
    retention: AudioRetention,
    activeMeetingId: string | null = null,
  ): Promise<AudioSweepResult> {
    const result: AudioSweepResult = { removedMeetings: [], removedSpools: 0 }
    if (!existsSync(this.root)) return result
    const now = this.now()
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      const id = entry.name
      if (!entry.isDirectory() || !SAFE_ID.test(id) || id === activeMeetingId) continue
      const found = meeting(id)
      const keptUntil = found ? audioKeptUntil(found, retention) : now
      if (keptUntil !== null && now >= keptUntil) {
        await this.remove(id)
        result.removedMeetings.push(id)
        continue
      }
      if (found && now >= pcmSpoolKeptUntil(found, retention)) {
        for (const name of readdirSync(join(this.root, id))) {
          if (!name.endsWith('.pcm')) continue
          await this.finish(id)
          rmSync(join(this.root, id, name), { force: true })
          result.removedSpools++
        }
      }
    }
    return result
  }

  private notePartLength(meetingId: string, partMs: number): void {
    const path = join(this.folder(meetingId), PARTS_FILE)
    if (existsSync(path)) return
    try {
      mkdirSync(this.folder(meetingId), { recursive: true })
      writeFileSync(path, JSON.stringify({ partMs }), { mode: 0o600 })
    } catch {
      // Read as thirty-minute parts; offsets would be off, but the audio is still kept.
    }
  }

  private write(meetingId: string, name: string, bytes: Uint8Array): void {
    const path = join(this.folder(meetingId), name)
    let writer = this.writers.get(path)
    if (!writer) {
      mkdirSync(this.folder(meetingId), { recursive: true })
      const stream = createWriteStream(path, { flags: 'a', mode: 0o600 })
      // A full disk should cost the saved audio, not the meeting.
      stream.on('error', () => this.writers.delete(path))
      writer = { meetingId, stream }
      this.writers.set(path, writer)
    }
    // Copied: the caller's buffer may be reused before the write happens.
    writer.stream.write(Buffer.from(bytes))
  }
}
