import type { Fetch } from '../providers/http'
import { diarize } from './diarize'
import { SPOOL_PIECE_MS, separateParts, type RememberedVoice, type SeparationResult, type Span } from './separation'

// Separating voices when the host keeps a meeting's audio as raw 16 kHz PCM rather than as
// compressed part files: the phone, whose Notetaker writes one-minute PCM files. The host only
// says how to read audio between two meeting times; the requests, the stitching across pieces and
// the reference clips are the same as desktop's (`separateParts`, `diarize`).

/** Reads a meeting's raw audio. Nothing here touches a file system. */
export interface PcmAudioSource {
  /** A WAV of the raw audio between two meeting times, or `null` when there is none. */
  wav(startMs: number, endMs: number, signal?: AbortSignal): Promise<Uint8Array | null>
}

export interface PcmSeparationInput {
  /**
   * The stretches of meeting time to send, one request each, in order (see `pcmPieces`). Within
   * a stretch, audio time and meeting time must run together: a pause in recording ends one.
   */
  pieces: readonly Span[]
  audio: PcmAudioSource
  baseUrl: string
  apiKey: string | null
  fetch?: Fetch
  model?: string
  /** Ask for segments as they finish (server-sent events). Off by default: phones read the whole answer. */
  stream?: boolean
  /** The most one request may take; `DIARIZE_REQUEST_TIMEOUT_MS` when not given. */
  requestTimeoutMs?: number
  /** Remembered voices to recognise: at most four are sent. */
  remembered?: readonly RememberedVoice[]
  signal: AbortSignal
  onProgress?(done: number, total: number): void
}

/** Splits raw audio as long as the service takes; `SPOOL_PIECE_MS` of 16 kHz mono stays under its 25 MB limit. */
export function pcmPieces(totalMs: number, cuts: readonly number[] = [], maxMs: number = SPOOL_PIECE_MS): Span[] {
  const length = Math.max(0, Math.floor(totalMs))
  const bounds = [...new Set(cuts.map(Math.round).filter((at) => at > 0 && at < length))].sort((a, b) => a - b)
  const pieces: Span[] = []
  let start = 0
  for (const end of [...bounds, length]) {
    for (let from = start; from < end; from += maxMs) pieces.push({ startMs: from, endMs: Math.min(end, from + maxMs) })
    start = end
  }
  return pieces
}

/**
 * Separates the voices in a meeting recorded as raw audio, with OpenAI's speaker-labelling model:
 * one request per piece, with clips of the voices heard so far passed along so labels stay
 * consistent from piece to piece.
 */
export function separatePcm(input: PcmSeparationInput): Promise<SeparationResult> {
  return separateParts<Span>({
    parts: input.pieces,
    offsetMs: (piece) => piece.startMs,
    remembered: input.remembered,
    clip: (startMs, endMs) => input.audio.wav(startMs, endMs, input.signal),
    signal: input.signal,
    onProgress: input.onProgress,
    diarize: async (piece, known, signal) => {
      const audio = await input.audio.wav(piece.startMs, piece.endMs, signal)
      // Past the end of the audio: nothing was said there.
      if (!audio) return []
      return diarize({
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
        audio,
        filename: `meeting-${Math.round(piece.startMs / 1000)}s.wav`,
        mimeType: 'audio/wav',
        known,
        stream: input.stream ?? false,
        signal,
        fetch: input.fetch,
        model: input.model,
        timeoutMs: input.requestTimeoutMs,
      })
    },
  })
}
