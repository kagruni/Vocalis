import { SAMPLE_RATE } from './wav'

export interface AudioChunk {
  pcm: Int16Array
  /** Offsets from the start of the recording. */
  startMs: number
  endMs: number
  /** Loudest 50 ms window, as RMS on a 0..1 scale. */
  peakLevel: number
}

export interface ChunkerOptions {
  /** Start looking for a pause to cut at once this much audio has built up. */
  targetMs: number
  /** Cut regardless of pauses at this length, so the transcript never lags far behind. */
  maxMs: number
  /** How far back from the end to look for a pause. */
  searchMs: number
}

const DEFAULTS: ChunkerOptions = { targetMs: 20_000, maxMs: 35_000, searchMs: 6_000 }

/** A window this quiet is a gap between phrases, a safe place to cut without splitting a word. */
export const PAUSE_LEVEL = 0.01
/** The window the pause finder measures loudness over. */
export const PAUSE_FRAME_MS = 100
const FRAME_MS = PAUSE_FRAME_MS

const toSamples = (ms: number): number => Math.round((ms / 1000) * SAMPLE_RATE)
const toMs = (samples: number): number => Math.round((samples / SAMPLE_RATE) * 1000)

/** Loudness of `pcm[start..end)` as RMS on a 0..1 scale. */
export function rms(pcm: Int16Array, start: number, end: number): number {
  let sum = 0
  for (let i = start; i < end; i++) {
    const sample = (pcm[i] ?? 0) / 32768
    sum += sample * sample
  }
  return end > start ? Math.sqrt(sum / (end - start)) : 0
}

function peak(pcm: Int16Array): number {
  const window = toSamples(50)
  let loudest = 0
  for (let start = 0; start < pcm.length; start += window) {
    loudest = Math.max(loudest, rms(pcm, start, Math.min(pcm.length, start + window)))
  }
  return loudest
}

/**
 * Cuts one channel of a long recording into pieces short enough to transcribe while the
 * meeting is still going, preferring to cut in a pause.
 */
export class ChannelChunker {
  private readonly options: ChunkerOptions
  private pending: Int16Array[] = []
  private pendingSamples = 0
  /** Position in the recording of the first pending sample. */
  private offsetSamples = 0

  constructor(options: Partial<ChunkerOptions> = {}) {
    this.options = { ...DEFAULTS, ...options }
  }

  /** Adds audio and returns any chunks that are now complete. */
  append(pcm: Int16Array): AudioChunk[] {
    if (pcm.length === 0) return []
    this.pending.push(pcm)
    this.pendingSamples += pcm.length

    const chunks: AudioChunk[] = []
    while (this.pendingSamples >= toSamples(this.options.targetMs)) {
      const buffered = this.merge()
      const cut = this.findCut(buffered)
      if (cut === null) break
      chunks.push(this.take(buffered, cut))
    }
    return chunks
  }

  /** Returns whatever is left when the recording ends, unless it is too short to hold a word. */
  flush(): AudioChunk | null {
    if (this.pendingSamples < toSamples(400)) {
      this.offsetSamples += this.pendingSamples
      this.pending = []
      this.pendingSamples = 0
      return null
    }
    const buffered = this.merge()
    return this.take(buffered, buffered.length)
  }

  private merge(): Int16Array {
    const first = this.pending[0]
    if (this.pending.length === 1 && first) return first
    const merged = new Int16Array(this.pendingSamples)
    let offset = 0
    for (const part of this.pending) {
      merged.set(part, offset)
      offset += part.length
    }
    this.pending = [merged]
    return merged
  }

  /** The sample at which to cut, or `null` to keep waiting for a pause. */
  private findCut(buffered: Int16Array): number | null {
    const frame = toSamples(FRAME_MS)
    const from = Math.max(frame, buffered.length - toSamples(this.options.searchMs))
    let quietest = Infinity
    let quietestAt = -1
    for (let start = from; start + frame <= buffered.length; start += frame) {
      const level = rms(buffered, start, start + frame)
      if (level < quietest) {
        quietest = level
        quietestAt = start
      }
    }
    const overdue = buffered.length >= toSamples(this.options.maxMs)
    if (quietestAt === -1 || (quietest >= PAUSE_LEVEL && !overdue)) return null
    return quietestAt + Math.floor(frame / 2)
  }

  private take(buffered: Int16Array, cut: number): AudioChunk {
    const pcm = buffered.slice(0, cut)
    const rest = buffered.slice(cut)
    const chunk: AudioChunk = {
      pcm,
      startMs: toMs(this.offsetSamples),
      endMs: toMs(this.offsetSamples + cut),
      peakLevel: peak(pcm),
    }
    this.offsetSamples += cut
    this.pending = rest.length > 0 ? [rest] : []
    this.pendingSamples = rest.length
    return chunk
  }
}
