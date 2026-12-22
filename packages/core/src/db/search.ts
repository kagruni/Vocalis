/**
 * Turns free text into a full-text query: every word must appear, matched by prefix. Quoting
 * each word keeps punctuation in the user's input from being read as query syntax.
 */
export function toFtsQuery(search: string): string {
  const words = search.match(/[\p{L}\p{N}]+/gu) ?? []
  return words.map((word) => `"${word}"*`).join(' ')
}
