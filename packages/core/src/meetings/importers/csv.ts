// A small CSV reader that follows RFC 4180: comma-separated fields, double quotes around fields
// that contain commas, quotes or line breaks, and "" for a quote inside a quoted field. Line
// breaks may be CRLF, LF or CR. A leading byte-order mark is ignored.

export interface CsvRecord {
  fields: string[]
  /** The 1-based line the record starts on, for reporting. */
  line: number
}

export interface CsvReadOptions {
  /** Stops with an error once a single field grows past this many characters. */
  maxFieldChars?: number
}

export class CsvError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message)
    this.name = 'CsvError'
  }
}

/**
 * Yields one record at a time, so a caller can stop early (say, past a row limit) without
 * parsing the rest. Blank lines are skipped. An unterminated quote runs to the end of the text
 * and is reported as an error.
 */
export function* readCsv(text: string, options: CsvReadOptions = {}): Generator<CsvRecord> {
  const maxField = options.maxFieldChars ?? Number.POSITIVE_INFINITY
  const length = text.length
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0
  let line = 1

  while (index < length) {
    const startLine = line
    const fields: string[] = []
    let endOfRecord = false

    while (!endOfRecord) {
      let field: string
      if (text[index] === '"') {
        // Quoted: runs to the next quote that is not doubled, across line breaks.
        const parts: string[] = []
        let size = 0
        index++
        for (;;) {
          const quote = text.indexOf('"', index)
          if (quote === -1) throw new CsvError('A quoted cell is never closed', startLine)
          const part = text.slice(index, quote)
          line += countLineBreaks(part)
          parts.push(part)
          size += part.length
          if (text[quote + 1] === '"') {
            parts.push('"')
            size++
            index = quote + 2
          } else {
            index = quote + 1
            break
          }
          if (size > maxField) throw new CsvError('A cell is larger than allowed', startLine)
        }
        field = parts.join('')
        // Anything between the closing quote and the next separator is kept, as spreadsheets do.
        const rest = unquotedEnd(text, index)
        field += text.slice(index, rest)
        index = rest
      } else {
        const end = unquotedEnd(text, index)
        field = text.slice(index, end)
        index = end
      }
      if (field.length > maxField) throw new CsvError('A cell is larger than allowed', startLine)
      fields.push(field)

      const separator = text[index]
      if (separator === ',') {
        index++
      } else {
        // A line break or the end of the text ends the record.
        if (separator === '\r') index += text[index + 1] === '\n' ? 2 : 1
        else if (separator === '\n') index++
        line++
        endOfRecord = true
      }
    }
    if (fields.length === 1 && fields[0] === '') continue
    yield { fields, line: startLine }
  }
}

/** Where an unquoted field ends: the next comma or line break, or the end of the text. */
function unquotedEnd(text: string, from: number): number {
  for (let index = from; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code === 44 || code === 10 || code === 13) return index
  }
  return text.length
}

function countLineBreaks(part: string): number {
  let count = 0
  for (let index = 0; index < part.length; index++) {
    const code = part.charCodeAt(index)
    if (code === 10 || (code === 13 && part.charCodeAt(index + 1) !== 10)) count++
  }
  return count
}

/** Every record at once. */
export function parseCsv(text: string, options?: CsvReadOptions): string[][] {
  return [...readCsv(text, options)].map((record) => record.fields)
}
