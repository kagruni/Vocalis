export const SAMPLE_RATE = 16_000

export interface RecordedAudio {
  /** Mono, 16-bit, `SAMPLE_RATE` Hz. */
  pcm: Int16Array
  durationMs: number
  /** Loudest 50 ms window, as RMS on a 0..1 scale. */
  peakLevel: number
}

/** Wraps mono 16-bit PCM in a RIFF/WAVE container. */
export function encodeWav(pcm: Int16Array, sampleRate: number = SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  const dataBytes = pcm.length * 2
  const out = new Uint8Array(44 + dataBytes)
  const view = new DataView(out.buffer)
  const ascii = (text: string, offset: number): void => {
    for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i)
  }
  ascii('RIFF', 0)
  view.setUint32(4, 36 + dataBytes, true)
  ascii('WAVE', 8)
  ascii('fmt ', 12)
  view.setUint32(16, 16, true) // fmt chunk size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // channels
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  ascii('data', 36)
  view.setUint32(40, dataBytes, true)
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i] ?? 0, true)
  return out
}

/** Collects PCM chunks as they arrive from the microphone and tracks how loud they got. */
export class PcmBuffer {
  private readonly chunks: Int16Array[] = []
  private samples = 0
  private peak = 0

  append(chunk: Int16Array): void {
    if (chunk.length === 0) return
    this.chunks.push(chunk)
    this.samples += chunk.length
    const window = Math.round(SAMPLE_RATE * 0.05)
    for (let start = 0; start < chunk.length; start += window) {
      const end = Math.min(chunk.length, start + window)
      let sum = 0
      for (let i = start; i < end; i++) {
        const sample = (chunk[i] ?? 0) / 32768
        sum += sample * sample
      }
      this.peak = Math.max(this.peak, Math.sqrt(sum / (end - start)))
    }
  }

  get durationMs(): number {
    return Math.round((this.samples / SAMPLE_RATE) * 1000)
  }

  finish(): RecordedAudio {
    const pcm = new Int16Array(this.samples)
    let offset = 0
    for (const chunk of this.chunks) {
      pcm.set(chunk, offset)
      offset += chunk.length
    }
    return { pcm, durationMs: this.durationMs, peakLevel: this.peak }
  }
}

/** IPC may hand back an `ArrayBuffer` or a view into a pooled buffer; copy so the bytes are aligned and ours. */
export function toInt16(data: ArrayBuffer | ArrayBufferView): Int16Array {
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data)
  const copy = bytes.slice(0, bytes.byteLength - (bytes.byteLength % 2))
  return new Int16Array(copy.buffer)
}
