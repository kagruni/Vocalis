import { toInt16 } from '@undertone/core/audio'

const LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  for (let index = 0; index < alphabet.length; index++) table[alphabet.charCodeAt(index)] = index
  return table
})()

/** Decodes standard base64 (padding optional, whitespace ignored). Invalid characters are skipped. */
export function base64ToBytes(base64: string): Uint8Array {
  const out = new Uint8Array(Math.floor((base64.length * 3) / 4))
  let length = 0
  let buffer = 0
  let bits = 0
  for (let index = 0; index < base64.length; index++) {
    const code = base64.charCodeAt(index)
    const value = code < 128 ? (LOOKUP[code] ?? -1) : -1
    if (value < 0) continue
    buffer = (buffer << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[length++] = (buffer >> bits) & 0xff
    }
  }
  return out.subarray(0, length)
}

/** Little-endian 16-bit PCM sent from native code as base64. */
export function base64ToPcm(base64: string): Int16Array {
  return toInt16(base64ToBytes(base64))
}
