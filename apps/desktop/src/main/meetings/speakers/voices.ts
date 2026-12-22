import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { encodeWav } from '@undertone/core/audio'
import { MAX_KNOWN_SPEAKERS, REFERENCE_MAX_MS, REFERENCE_MIN_MS, type RememberedVoice } from '@undertone/core/speakers'
import type { VoiceClip } from '@undertone/core/types'
import type { Database } from '../../store/database'

/** Person ids are UUIDs; nothing else becomes a file name. */
const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/

/** What a WAV file holds, when it is one this app can use. */
export interface WavInfo {
  sampleRate: number
  samples: Int16Array
}

/** Reads a 16-bit mono PCM WAV file; `null` for anything else. */
export function readWav(bytes: Uint8Array): WavInfo | null {
  if (bytes.length < 44) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number): string => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null
  let offset = 12
  let format: { channels: number; rate: number; bits: number; code: number } | null = null
  while (offset + 8 <= bytes.length) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ' && size >= 16) {
      format = { code: view.getUint16(body, true), channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) }
    } else if (id === 'data') {
      if (!format || format.code !== 1 || format.channels !== 1 || format.bits !== 16 || format.rate < 8000 || format.rate > 48000) return null
      const end = Math.min(bytes.length, body + size)
      const copy = bytes.slice(body, end - ((end - body) % 2))
      return { sampleRate: format.rate, samples: new Int16Array(copy.buffer, 0, copy.length / 2) }
    }
    offset = body + size + (size % 2)
  }
  return null
}

/**
 * Voice clips of people the user named and chose to remember, in `<root>/<person id>.wav`, so
 * they can be recognised in later meetings. They never leave this computer except as known-speaker
 * references to the separation service.
 */
export class VoiceStore {
  constructor(
    private readonly root: string,
    private readonly db: Pick<Database, 'saveVoiceClip' | 'listVoiceClips' | 'voiceClipFile' | 'deleteVoiceClip' | 'listPeople'>,
  ) {}

  list(): VoiceClip[] {
    return this.db.listVoiceClips()
  }

  /** Keeps a clip for a person, replacing any earlier one. Longer clips are cut to the 10 s the model takes. */
  save(personId: string, wav: Uint8Array, meetingId: string | null): VoiceClip {
    if (!SAFE_ID.test(personId)) throw new Error('Invalid person')
    const info = readWav(wav)
    if (!info) throw new Error('That clip is not audio this app can keep')
    const maxSamples = Math.floor((REFERENCE_MAX_MS * info.sampleRate) / 1000)
    const samples = info.samples.length > maxSamples ? info.samples.subarray(0, maxSamples) : info.samples
    const durationMs = Math.round((samples.length * 1000) / info.sampleRate)
    if (durationMs < REFERENCE_MIN_MS) throw new Error('That clip is too short to recognise a voice by (it needs at least 2 seconds)')
    const file = `${personId}.wav`
    const bytes = encodeWav(samples, info.sampleRate)
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    writeFileSync(join(this.root, file), bytes, { mode: 0o600 })
    return this.db.saveVoiceClip({ personId, file, durationMs, bytes: bytes.length, meetingId })
  }

  read(personId: string): Uint8Array | null {
    const file = this.db.voiceClipFile(personId)
    if (!file || !SAFE_ID.test(file.replace(/\.wav$/, ''))) return null
    const path = join(this.root, file)
    return existsSync(path) ? new Uint8Array(readFileSync(path)) : null
  }

  remove(personId: string): void {
    const file = this.db.deleteVoiceClip(personId)
    if (file && SAFE_ID.test(file.replace(/\.wav$/, ''))) rmSync(join(this.root, file), { force: true })
  }

  /** Forgets every clip, e.g. when remembering voices is switched off. */
  removeAll(): void {
    for (const clip of this.list()) this.remove(clip.personId)
  }

  /**
   * The remembered voices to offer for a meeting, at most four. When the meeting has an attendee
   * list, only the clips of people on it are sent (matched by name or email); clips of anyone
   * else stay on this computer.
   */
  references(attendees: readonly string[]): RememberedVoice[] {
    const wanted = new Set(attendees.map((name) => name.trim().toLowerCase()).filter(Boolean))
    const emails = new Map(this.db.listPeople().map((person) => [person.id, person.email?.toLowerCase() ?? null]))
    const invited = (clip: VoiceClip): boolean => wanted.has(clip.personName.trim().toLowerCase()) || wanted.has(emails.get(clip.personId) ?? '')
    const clips = wanted.size > 0 ? this.list().filter(invited) : this.list()
    const voices: RememberedVoice[] = []
    for (const clip of clips) {
      const wav = this.read(clip.personId)
      if (wav) voices.push({ id: clip.personId, wav })
      if (voices.length >= MAX_KNOWN_SPEAKERS) break
    }
    return voices
  }
}
