import type { SpeakerSeparationMethod, TranscriptionProvider } from '../types'
import {
  DIARIZE_SHUTDOWN_AT,
  MAX_DIARIZE_DURATION_MS,
  MAX_DIARIZE_UPLOAD_BYTES,
  MAX_KNOWN_SPEAKERS,
  REFERENCE_MAX_MS,
  REFERENCE_MIN_MS,
  wavDurationMs,
  type DiarizedSegment,
  type KnownSpeaker,
} from './diarize'

// Speaker separation for a recorded meeting: the "others" channel (everyone but the user) is
// split into voices after the meeting ends. Platform-free: the host reads the audio files, cuts
// clips and makes the requests; this decides what to send and how to stitch the answers.

/** Which service separates voices. Only OpenAI's hosted model exists today (decision D5). */
export type SeparationMethod = SpeakerSeparationMethod

/** One stretch of speech by one voice, in meeting time. */
export interface SeparatedSegment {
  /** A key for the voice, stable within one separation run: `v1`, `v2`… */
  voice: string
  startMs: number
  endMs: number
  text: string
}

export interface SeparatedVoice {
  key: string
  /** When the voice was matched to a remembered voice: the id the host gave it. */
  rememberedId: string | null
  /** Total speaking time. */
  talkMs: number
  /** Start of its first line, for numbering voices in order of appearance. */
  firstMs: number
}

export interface SeparationResult {
  segments: SeparatedSegment[]
  voices: SeparatedVoice[]
  /** Whether reference clips could be cut to keep voices consistent across parts. */
  referencesUsed: boolean
}

/** A voice the user chose to remember, offered to the model as a known speaker. */
export interface RememberedVoice {
  /** The host's id for it (a person id). */
  id: string
  /** A WAV clip of 2–10 s. */
  wav: Uint8Array
}

/**
 * Splits a meeting's "others" audio into voices. The desktop implementation sends each
 * 30-minute part to OpenAI; another service would plug in here.
 */
export interface SpeakerSeparator {
  separate(input: {
    /**
     * The other side's audio, one entry per request, with where it starts in the meeting. An
     * entry with `pcm` is sent as the raw audio of that span (see `planRequestParts`).
     */
    parts: RequestPart[]
    /** Remembered voices to recognise: at most four are sent. */
    references: RememberedVoice[]
    /** A WAV clip of the other side's audio between two meeting times, or `null` when the raw audio is gone. */
    clip(startMs: number, endMs: number): Uint8Array | null
    signal: AbortSignal
    /** Called after each part. */
    onProgress?(done: number, total: number): void
  }): Promise<SeparationResult>
}

/** One request's worth of the other side's audio. */
export interface RequestPart {
  /** The kept compressed file this audio comes from. */
  file: string
  /** Where this audio starts in the meeting. */
  offsetMs: number
  /** How long it is, when known. */
  durationMs?: number
  /** Set when the file itself is too big or too long to send: send this span of the raw audio instead. */
  pcm?: Span
}

/** Raw 16 kHz 16-bit audio is 32 kB a second: ten minutes is about 19 MB, under the 25 MB limit. */
export const SPOOL_PIECE_MS = 10 * 60_000
/** Kept clear of the upload limit, for the multipart wrapping. */
const UPLOAD_HEADROOM_BYTES = 512 * 1024

/**
 * Which requests to make for a meeting's kept parts. A part within the service's limits (25 MB,
 * `MAX_DIARIZE_DURATION_MS`) is sent as it is. A bigger or longer one (meetings recorded before
 * parts became 20 minutes long, or a loud stereo recording) is sent as ten-minute pieces of the
 * raw audio while that is still kept; without it, the part is left out and its live lines stay.
 */
export function planRequestParts(input: {
  parts: readonly { file: string; offsetMs: number; durationMs: number; bytes: number }[]
  hasSpool: boolean
}): { send: RequestPart[]; skipped: { file: string; offsetMs: number; durationMs: number }[] } {
  const send: RequestPart[] = []
  const skipped: { file: string; offsetMs: number; durationMs: number }[] = []
  for (const part of input.parts) {
    const fits = part.durationMs <= MAX_DIARIZE_DURATION_MS && part.bytes <= MAX_DIARIZE_UPLOAD_BYTES - UPLOAD_HEADROOM_BYTES
    if (fits) {
      send.push({ file: part.file, offsetMs: part.offsetMs, durationMs: part.durationMs })
      continue
    }
    if (!input.hasSpool) {
      skipped.push({ file: part.file, offsetMs: part.offsetMs, durationMs: part.durationMs })
      continue
    }
    const end = part.offsetMs + part.durationMs
    for (let start = part.offsetMs; start < end; start += SPOOL_PIECE_MS) {
      const pieceEnd = Math.min(end, start + SPOOL_PIECE_MS)
      send.push({ file: part.file, offsetMs: start, durationMs: pieceEnd - start, pcm: { startMs: start, endMs: pieceEnd } })
    }
  }
  return { send, skipped }
}

/** Whether a clip can be passed as a known speaker: a WAV of 2–10 s. */
export function usableReference(wav: Uint8Array | null | undefined): wav is Uint8Array {
  if (!wav) return false
  const duration = wavDurationMs(wav)
  return duration !== null && duration >= REFERENCE_MIN_MS && duration <= REFERENCE_MAX_MS
}

export type SeparatorUnavailableReason = 'off' | 'retired' | 'needsOpenAI' | 'noKey'

export type SeparatorAvailability = { ok: true } | { ok: false; reason: SeparatorUnavailableReason; message: string }

/**
 * Whether speakers can be separated right now. `now` is passed in so the shutdown date can be
 * tested. Separation uses the OpenAI key the user gave for speech-to-text.
 */
export function separatorAvailability(input: {
  method: SeparationMethod
  provider: TranscriptionProvider
  hasKey: boolean
  now: number
}): SeparatorAvailability {
  if (input.method === 'off') return { ok: false, reason: 'off', message: 'Speaker identification is switched off in Settings.' }
  if (input.now >= DIARIZE_SHUTDOWN_AT) {
    return {
      ok: false,
      reason: 'retired',
      message: "Speaker identification is unavailable: OpenAI retired the model it used on 26 Feb 2027, so voices stay as Me and Others.",
    }
  }
  if (input.provider !== 'openai') {
    return { ok: false, reason: 'needsOpenAI', message: 'Speaker identification needs OpenAI as the speech-to-text service.' }
  }
  if (!input.hasKey) return { ok: false, reason: 'noKey', message: 'Add an OpenAI API key in Settings to identify speakers.' }
  return { ok: true }
}

/** A span of meeting time. */
export interface Span {
  startMs: number
  endMs: number
}

/** Target length of a reference or listening clip, inside the model's 2–10 s window. */
export const CLIP_TARGET_MS = 8_000
/** A listening clip in the naming panel. */
export const LISTEN_CLIP_MS = 6_000
/** Lines of one voice this close together count as one stretch of speech. */
const JOIN_GAP_MS = 400
/** Kept clear of the edges of a stretch, where another voice may still be fading. */
const EDGE_MS = 250

/**
 * The best stretch of one voice to cut a clip from: the longest run of its own lines that no
 * other voice overlaps, trimmed to at most `maxMs`. `null` when nothing is at least `minMs` long.
 */
export function pickClipWindow(
  own: readonly Span[],
  others: readonly Span[],
  options: { minMs?: number; maxMs?: number } = {},
): Span | null {
  const minMs = options.minMs ?? REFERENCE_MIN_MS
  const maxMs = Math.min(options.maxMs ?? CLIP_TARGET_MS, REFERENCE_MAX_MS)
  const sorted = [...own].filter((span) => span.endMs > span.startMs).sort((a, b) => a.startMs - b.startMs)
  const runs: Span[] = []
  for (const span of sorted) {
    const last = runs.at(-1)
    if (last && span.startMs - last.endMs <= JOIN_GAP_MS) last.endMs = Math.max(last.endMs, span.endMs)
    else runs.push({ ...span })
  }
  // Cut each run where another voice talks over it.
  const clean: Span[] = []
  for (const run of runs) {
    let pieces: Span[] = [run]
    for (const other of others) {
      pieces = pieces.flatMap((piece) => {
        if (other.endMs <= piece.startMs || other.startMs >= piece.endMs) return [piece]
        return [
          { startMs: piece.startMs, endMs: other.startMs },
          { startMs: other.endMs, endMs: piece.endMs },
        ].filter((part) => part.endMs > part.startMs)
      })
    }
    clean.push(...pieces)
  }
  let best: Span | null = null
  for (const piece of clean) {
    const inner = piece.endMs - piece.startMs > minMs + 2 * EDGE_MS ? { startMs: piece.startMs + EDGE_MS, endMs: piece.endMs - EDGE_MS } : piece
    const length = inner.endMs - inner.startMs
    if (length < minMs) continue
    if (!best || length > best.endMs - best.startMs) best = inner
  }
  if (!best) return null
  if (best.endMs - best.startMs > maxMs) {
    // The middle of a long stretch: past any greeting, before any hand-over.
    const middle = (best.startMs + best.endMs) / 2
    best = { startMs: Math.round(middle - maxMs / 2), endMs: Math.round(middle - maxMs / 2) + maxMs }
  }
  return best
}

interface VoiceState extends SeparatedVoice {
  /** A clip of this voice, to pass as a reference for later parts. */
  clip: Uint8Array | null
  spans: Span[]
}

/**
 * Runs separation part by part and stitches the answers together.
 *
 * Labels are not consistent between requests, so after a part, a clean clip of each voice is cut
 * from the raw audio and passed as a known speaker for the next parts; the model then labels that
 * voice with the name it was given. The model takes at most four known speakers: the four who
 * have talked longest are passed, and remembered voices fill any spare places. A voice heard in a
 * later part that matches none of them becomes a new voice, which the user can merge.
 */
export async function separateParts<P>(input: {
  parts: readonly P[]
  offsetMs(part: P): number
  diarize(part: P, known: KnownSpeaker[], signal: AbortSignal): Promise<DiarizedSegment[]>
  /** May answer asynchronously, for hosts that read their audio files that way (the phone). */
  clip(startMs: number, endMs: number): Uint8Array | null | Promise<Uint8Array | null>
  remembered?: readonly RememberedVoice[]
  signal: AbortSignal
  onProgress?(done: number, total: number): void
}): Promise<SeparationResult> {
  const voices = new Map<string, VoiceState>()
  const segments: SeparatedSegment[] = []
  // A clip outside the 2–10 s the service takes would fail the whole request, so it is left out.
  const remembered = (input.remembered ?? [])
    .filter((voice) => usableReference(voice.wav))
    .slice(0, MAX_KNOWN_SPEAKERS)
    .map((voice, index) => ({ ...voice, name: `Remembered ${index + 1}` }))
  let referencesUsed = false
  const newVoice = (rememberedId: string | null, clip: Uint8Array | null): VoiceState => {
    const key = `v${voices.size + 1}`
    const state: VoiceState = { key, rememberedId, talkMs: 0, firstMs: Number.POSITIVE_INFINITY, clip, spans: [] }
    voices.set(key, state)
    return state
  }

  for (const [index, part] of input.parts.entries()) {
    input.signal.throwIfAborted()
    // Known speakers for this part: voices heard so far, longest talkers first, then remembered
    // voices not yet heard. Names are our own keys, so the answer maps straight back.
    const carried = [...voices.values()].filter((voice) => usableReference(voice.clip)).sort((a, b) => b.talkMs - a.talkMs)
    const heardRemembered = new Set([...voices.values()].map((voice) => voice.rememberedId).filter(Boolean))
    const offered: { name: string; wav: Uint8Array; voice: VoiceState | null; rememberedId: string | null }[] = [
      ...carried.map((voice) => ({ name: voiceName(voice.key), wav: voice.clip!, voice, rememberedId: null })),
      ...remembered.filter((voice) => !heardRemembered.has(voice.id)).map((voice) => ({ name: voice.name, wav: voice.wav, voice: null, rememberedId: voice.id })),
    ].slice(0, MAX_KNOWN_SPEAKERS)
    if (carried.length > 0 && offered.some((entry) => entry.voice)) referencesUsed = true

    const answer = await input.diarize(
      part,
      offered.map(({ name, wav }) => ({ name, wav })),
      input.signal,
    )
    const offset = input.offsetMs(part)
    const byLabel = new Map<string, VoiceState>()
    for (const line of answer) {
      let voice = byLabel.get(line.speaker)
      if (!voice) {
        const match = offered.find((entry) => entry.name.toLowerCase() === line.speaker.toLowerCase())
        voice = match?.voice ?? newVoice(match?.rememberedId ?? null, match?.rememberedId ? (match.wav ?? null) : null)
        byLabel.set(line.speaker, voice)
      }
      const span = { startMs: line.startMs + offset, endMs: line.endMs + offset }
      voice.spans.push(span)
      voice.talkMs += span.endMs - span.startMs
      voice.firstMs = Math.min(voice.firstMs, span.startMs)
      segments.push({ voice: voice.key, ...span, text: line.text })
    }
    // Clips for voices that have none yet, while the next parts are still to come. Voices from
    // earlier parts are tried again, in case their first clip came back unusable.
    if (index < input.parts.length - 1) {
      for (const voice of voices.values()) {
        if (voice.clip) continue
        const others = [...voices.values()].filter((other) => other !== voice).flatMap((other) => other.spans)
        const span = pickClipWindow(voice.spans, others)
        // The raw audio can end early (or be gone); a clip too short is tried again after a later part.
        const clip = span ? await input.clip(span.startMs, span.endMs) : null
        if (usableReference(clip)) voice.clip = clip
      }
    }
    input.onProgress?.(index + 1, input.parts.length)
  }

  segments.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  return {
    segments,
    voices: [...voices.values()]
      .filter((voice) => voice.talkMs > 0 || voice.spans.length > 0)
      .map(({ key, rememberedId, talkMs, firstMs }) => ({ key, rememberedId, talkMs, firstMs: Number.isFinite(firstMs) ? firstMs : 0 })),
    referencesUsed,
  }
}

/** The name a voice is passed under as a known speaker. */
export function voiceName(key: string): string {
  return `Voice ${key.replace(/^v/, '')}`
}
