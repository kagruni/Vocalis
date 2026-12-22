import type { ProviderError } from '../providers/errors'
import type { FinalInfo, TurnSpan } from './turns'

export interface StreamOpenOptions {
  /** `auto`, or an ISO 639-1 code. */
  language: string
  vocabulary: string[]
  prompt?: string
  /**
   * Names this stream's turns (`<prefix>-1`, …). Streams whose turns end up side by side, such
   * as a meeting's two channels, need different ones. Defaults to `turn`.
   */
  turnPrefix?: string
  /** Aborting it is the same as `cancel()`. */
  signal?: AbortSignal
  /**
   * Transcribes one turn's 16 kHz audio as a file when the stream loses it (a dropped
   * connection, a failed item, no final in time). Without one, such turns end as `failed`.
   */
  fallback?: (pcm16k: Int16Array, signal: AbortSignal) => Promise<{ text: string; language: string | null }>
}

/**
 * Live transcription for one provider and model. `start` returns at once: the stream connects in
 * the background and buffers audio until it is ready (see `TranscriptStream.ready`).
 */
export interface StreamingTranscriber {
  start(options: StreamOpenOptions): TranscriptStream
  /** `start`, resolved; for callers that want to await something. */
  open(options: StreamOpenOptions): Promise<TranscriptStream>
}

export type PartialListener = (turnId: string, text: string) => void
export type FinalListener = (turnId: string, text: string, turn: TurnSpan, info: FinalInfo) => void
export type ErrorListener = (error: ProviderError) => void

/**
 * One live transcription. Audio goes in as it is captured; the caller says where each turn ends;
 * text comes back as partials while a turn is in progress and one final per committed turn, in
 * commit order. Every committed turn gets exactly one final, even if the stream failed.
 */
export interface TranscriptStream {
  /** Resolves once the service is ready for audio; rejects if it never gets there. Audio sent before is buffered. */
  readonly ready: Promise<void>
  /** 16 kHz mono PCM; resampled to the service's rate inside. */
  append(pcm16k: Int16Array): void
  /** Ends the current turn. Returns its id, or `null` when there was too little audio to commit. */
  commit(turn: TurnSpan): string | null
  on(event: 'partial', listener: PartialListener): void
  on(event: 'final', listener: FinalListener): void
  on(event: 'error', listener: ErrorListener): void
  /** Waits for outstanding finals (within a time limit, then the fallback), then disconnects. Uncommitted audio is dropped. */
  close(): Promise<void>
  /** Disconnects at once. No more events. */
  cancel(): void
}
