// Capture runs at 16 kHz everywhere; OpenAI's realtime socket wants 24 kHz. Speech has nothing
// above 8 kHz, so straight-line interpolation between neighbouring samples loses nothing that
// matters and costs almost nothing.

/**
 * Upsamples a stream of 16 kHz mono PCM to 24 kHz, one chunk at a time. Output sample `k` sits at
 * input position `2k / 3`; the last input sample of each chunk is kept so that the seam between
 * chunks is interpolated as if the audio had arrived in one piece.
 */
export class Upsampler16kTo24k {
  /** Output samples produced so far. */
  private produced = 0
  /** Input samples seen before the current chunk. */
  private consumed = 0
  /** The input sample just before the current chunk. */
  private previous = 0

  push(chunk: Int16Array): Int16Array {
    const end = this.consumed + chunk.length
    const out = new Int16Array(Math.ceil((chunk.length * 3) / 2) + 2)
    let written = 0
    const at = (index: number): number => (index < this.consumed ? this.previous : (chunk[index - this.consumed] ?? 0))
    for (;;) {
      const numerator = 2 * this.produced
      const index = Math.floor(numerator / 3)
      const remainder = numerator - index * 3
      if (remainder === 0) {
        if (index >= end) break
        out[written++] = at(index)
      } else {
        if (index + 1 >= end) break
        const a = at(index)
        out[written++] = Math.round(a + ((at(index + 1) - a) * remainder) / 3)
      }
      this.produced++
    }
    if (chunk.length > 0) this.previous = chunk[chunk.length - 1] ?? 0
    this.consumed = end
    return out.subarray(0, written)
  }
}

/** Upsamples one complete 16 kHz recording to 24 kHz. */
export function upsample16kTo24k(pcm: Int16Array): Int16Array {
  return new Upsampler16kTo24k().push(pcm)
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Little-endian PCM16 bytes as base64, the encoding realtime audio events carry. */
export function pcm16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 2)
  for (let i = 0; i < pcm.length; i++) {
    const sample = pcm[i] ?? 0
    bytes[i * 2] = sample & 0xff
    bytes[i * 2 + 1] = (sample >> 8) & 0xff
  }
  return bytesToBase64(bytes)
}

export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  let line = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    const triple = (a << 16) | (b << 8) | c
    line +=
      BASE64.charAt((triple >> 18) & 63) +
      BASE64.charAt((triple >> 12) & 63) +
      (i + 1 < bytes.length ? BASE64.charAt((triple >> 6) & 63) : '=') +
      (i + 2 < bytes.length ? BASE64.charAt(triple & 63) : '=')
    // Keep the pieces short; building one huge string by `+=` is slow in some engines.
    if (line.length >= 4096) {
      parts.push(line)
      line = ''
    }
  }
  parts.push(line)
  return parts.join('')
}
