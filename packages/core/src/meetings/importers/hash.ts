/**
 * A short, stable fingerprint of some text (two independent 32-bit FNV-1a hashes, as hex).
 * Used to recognise the same export on a second import; not for anything security-related.
 */
export function fingerprint(text: string): string {
  let a = 0x811c9dc5
  let b = 0x01000193 ^ 0x5bd1e995
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 0x01000193)
    b = Math.imul(b ^ code, 0x5bd1e995) ^ (b >>> 15)
  }
  const hex = (value: number): string => (value >>> 0).toString(16).padStart(8, '0')
  return `${hex(a)}${hex(b)}`
}
