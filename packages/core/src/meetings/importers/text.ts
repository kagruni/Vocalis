// Small helpers the export readers share: dates written for people, clock stamps, cleanup.

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
  january: 0, february: 1, march: 2, april: 3, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
}

/** UTC offsets in minutes for the zone abbreviations exports commonly end a date with. */
const ZONES: Record<string, number> = {
  UTC: 0, GMT: 0, Z: 0, WET: 0, WEST: 60, BST: 60, CET: 60, CEST: 120, EET: 120, EEST: 180, MSK: 180,
  IST: 330, SGT: 480, HKT: 480, AWST: 480, JST: 540, KST: 540, ACST: 570, ACDT: 630, AEST: 600, AEDT: 660,
  NZST: 720, NZDT: 780, HST: -600, AKST: -540, AKDT: -480, PST: -480, PDT: -420, MST: -420, MDT: -360,
  CST: -360, CDT: -300, EST: -300, EDT: -240, AST: -240, ADT: -180, NST: -210, NDT: -150, BRT: -180,
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i
/** "Nov 3, 2025", "November 3, 2025 at 3:04 PM PST", "Nov 3 2025 15:04 +0100". */
const WRITTEN =
  /^(?:[A-Za-z]+,?\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?:,?\s*(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?)?\s*(?:(?:GMT|UTC)?([+-]\d{1,2}:?\d{2})|\(?([A-Za-z]{1,5})\)?)?$/
/** "3 November 2025", "3 Nov 2025 15:04". */
const WRITTEN_DAY_FIRST =
  /^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})(?:,?\s*(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?)?\s*(?:(?:GMT|UTC)?([+-]\d{1,2}:?\d{2})|\(?([A-Za-z]{1,5})\)?)?$/

function offsetMinutes(value: string): number {
  const match = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(value)
  if (!match) return 0
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? 0)
  return match[1] === '-' ? -minutes : minutes
}

/** Builds an epoch time from parts, in the given zone, or in the local zone when none is given. */
function build(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  offset: number | null,
): number | null {
  if (month < 0 || month > 11 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null
  const local = new Date(year, month, day, hour, minute, second, ms)
  if (local.getMonth() !== month || local.getDate() !== day) return null
  if (offset === null) return local.getTime()
  return Date.UTC(year, month, day, hour, minute, second, ms) - offset * 60_000
}

function twelveHour(hour: number, meridiem: string | undefined): number {
  if (!meridiem) return hour
  const pm = meridiem.toLowerCase().startsWith('p')
  return (hour % 12) + (pm ? 12 : 0)
}

/**
 * Reads a date as exports write it: ISO 8601, or written out in English ("Nov 3, 2025 3:04 PM
 * PST"). A date without a time is taken as midday; one without a zone as local time. Returns
 * epoch ms, or `null` when it cannot be read.
 */
export function parseExportDate(raw: string): number | null {
  const text = raw.trim().replace(/\s+/g, ' ')
  if (!text) return null

  const iso = ISO.exec(text)
  if (iso) {
    const [, year, month, day, hour, minute, second, fraction, zone] = iso
    const offset = zone ? (zone.toUpperCase() === 'Z' ? 0 : offsetMinutes(zone)) : null
    return build(
      Number(year),
      Number(month) - 1,
      Number(day),
      hour === undefined ? 12 : Number(hour),
      Number(minute ?? 0),
      Number(second ?? 0),
      fraction ? Math.round(Number(`0.${fraction}`) * 1000) : 0,
      hour === undefined ? null : offset,
    )
  }

  const written = WRITTEN.exec(text)
  const dayFirst = written ? null : WRITTEN_DAY_FIRST.exec(text)
  const match = written ?? dayFirst
  if (match) {
    const [monthName, dayText] = written ? [match[1], match[2]] : [match[2], match[1]]
    const [, , , year, hour, minute, second, meridiem, numericZone, namedZone] = match
    const month = MONTHS[(monthName ?? '').toLowerCase()]
    if (month === undefined) return null
    let offset: number | null = null
    if (numericZone) offset = offsetMinutes(numericZone.length <= 3 ? `${numericZone}:00` : numericZone)
    else if (namedZone) {
      const known = ZONES[namedZone.toUpperCase()]
      if (known === undefined) return null
      offset = known
    }
    const hasTime = hour !== undefined
    return build(
      Number(year),
      month,
      Number(dayText),
      hasTime ? twelveHour(Number(hour), meridiem) : 12,
      Number(minute ?? 0),
      Number(second ?? 0),
      0,
      hasTime ? offset : null,
    )
  }
  return parseLooseDate(text)
}

/**
 * Last resort for shapes the patterns above do not cover, such as `Mon Nov 03 2025 15:04:05
 * GMT+0100 (Central European Standard Time)` or `11/03/2025 15:04`: the platform's own date
 * reader, once a trailing zone name in brackets is removed. Only accepted when the text has a
 * four-digit year, so a stray number is not mistaken for a date.
 */
function parseLooseDate(text: string): number | null {
  if (!/\b\d{4}\b/.test(text) || !/\d{1,2}\D+\d{1,2}|[A-Za-z]{3}/.test(text)) return null
  const time = Date.parse(text.replace(/\s*\([^)]*\)\s*$/, ''))
  return Number.isFinite(time) ? time : null
}

/** `1:02:03`, `02:03` or `2:03` as milliseconds; `null` if it is not a clock stamp. */
export function parseClockStamp(value: string): number | null {
  const match = /^(\d{1,3}):(\d{2})(?::(\d{2}))?(?:[.,](\d{1,3}))?$/.exec(value.trim())
  if (!match) return null
  const [, first, second, third, fraction] = match
  const ms = fraction ? Math.round(Number(`0.${fraction}`) * 1000) : 0
  if (third !== undefined) {
    if (Number(second) > 59 || Number(third) > 59) return null
    return (Number(first) * 3600 + Number(second) * 60 + Number(third)) * 1000 + ms
  }
  if (Number(second) > 59) return null
  return (Number(first) * 60 + Number(second)) * 1000 + ms
}

/** Removes control characters other than tabs and line breaks, which exports sometimes carry. */
export function stripControlCharacters(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}

/** Size of a string once encoded as UTF-8, without encoding it. */
export function utf8Length(text: string): number {
  let bytes = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      bytes += 4
      index++
    } else bytes += 3
  }
  return bytes
}

/** Whether a decoded file looks like it was not UTF-8 text at all (many replacement characters or NULs). */
export function looksBinary(text: string): boolean {
  const sample = text.slice(0, 4000)
  if (!sample) return false
  let bad = 0
  for (let index = 0; index < sample.length; index++) {
    const code = sample.charCodeAt(index)
    if (code === 0 || code === 0xfffd) bad++
  }
  return bad > sample.length / 20
}
