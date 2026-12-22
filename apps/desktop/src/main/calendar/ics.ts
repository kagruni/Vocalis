import type { CalendarEvent } from '@undertone/core/types'

interface Property {
  name: string
  params: Record<string, string>
  value: string
}

/** A date-time as written in the file, before any time zone is applied. */
interface WallTime {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

/** Outlook writes Windows zone names; these are the common ones. Anything else falls back to local time. */
const WINDOWS_ZONES: Record<string, string> = {
  'UTC': 'UTC',
  'GMT Standard Time': 'Europe/London',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Romance Standard Time': 'Europe/Paris',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Helsinki',
  'GTB Standard Time': 'Europe/Bucharest',
  'Turkey Standard Time': 'Europe/Istanbul',
  'Russian Standard Time': 'Europe/Moscow',
  'Israel Standard Time': 'Asia/Jerusalem',
  'Arabian Standard Time': 'Asia/Dubai',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Singapore Standard Time': 'Asia/Singapore',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'New Zealand Standard Time': 'Pacific/Auckland',
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Atlantic Standard Time': 'America/Halifax',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'Argentina Standard Time': 'America/Buenos_Aires',
  'South Africa Standard Time': 'Africa/Johannesburg',
}

const CALL_LINK =
  /https?:\/\/[^\s<>"')\]]*(?:zoom\.us\/(?:j|my|w)\/|meet\.google\.com\/|teams\.microsoft\.com\/l\/meetup-join|teams\.live\.com\/meet|webex\.com\/|whereby\.com\/|meet\.jit\.si\/|chime\.aws\/|gotomeet\.me\/|bluejeans\.com\/)[^\s<>"')\]]*/i

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const DAY_MS = 86_400_000
/** Upper bound on occurrences examined per event, so a pathological rule cannot spin forever. */
const MAX_OCCURRENCES = 5000

function unfold(text: string): string[] {
  const lines: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    if (/^[ \t]/.test(raw) && lines.length > 0) lines[lines.length - 1] += raw.slice(1)
    else if (raw) lines.push(raw)
  }
  return lines
}

/** Splits `NAME;PARAM=value;PARAM="quoted: value":VALUE`, respecting quotes around parameter values. */
function parseProperty(line: string): Property | null {
  let quoted = false
  let colon = -1
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (char === '"') quoted = !quoted
    else if (char === ':' && !quoted) {
      colon = i
      break
    }
  }
  if (colon === -1) return null
  const [name = '', ...rawParams] = line.slice(0, colon).split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/)
  const params: Record<string, string> = {}
  for (const raw of rawParams) {
    const equals = raw.indexOf('=')
    if (equals > 0) params[raw.slice(0, equals).toUpperCase()] = raw.slice(equals + 1).replace(/^"|"$/g, '')
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) }
}

function unescapeText(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_, char: string) => (char === 'n' || char === 'N' ? '\n' : char))
}

function parseWallTime(value: string): { wall: WallTime; utc: boolean; dateOnly: boolean } | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim())
  if (!match) return null
  const [, year, month, day, hour, minute, second, zulu] = match
  return {
    wall: {
      year: Number(year),
      month: Number(month),
      day: Number(day),
      hour: Number(hour ?? 0),
      minute: Number(minute ?? 0),
      second: Number(second ?? 0),
    },
    utc: zulu === 'Z',
    dateOnly: hour === undefined,
  }
}

const formatters = new Map<string, Intl.DateTimeFormat | null>()

function formatterFor(zone: string): Intl.DateTimeFormat | null {
  if (!formatters.has(zone)) {
    let formatter: Intl.DateTimeFormat | null = null
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: WINDOWS_ZONES[zone] ?? zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      })
    } catch {
      // Not a zone this runtime knows; the caller treats the time as local.
    }
    formatters.set(zone, formatter)
  }
  return formatters.get(zone) ?? null
}

const asUtc = (wall: WallTime): number =>
  Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)

/** The instant at which clocks in `zone` (or the local zone, when `null`) read `wall`. */
function toInstant(wall: WallTime, zone: string | null, utc: boolean): number {
  if (utc) return asUtc(wall)
  const formatter = zone ? formatterFor(zone) : null
  if (!formatter) {
    return new Date(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second).getTime()
  }
  // Find the zone's offset at a first guess, apply it, and repeat once in case that crossed a DST change.
  let instant = asUtc(wall)
  for (let pass = 0; pass < 2; pass++) {
    const parts: Record<string, number> = {}
    for (const part of formatter.formatToParts(new Date(instant))) {
      if (part.type !== 'literal') parts[part.type] = Number(part.value)
    }
    const shown = Date.UTC(
      parts.year ?? 0,
      (parts.month ?? 1) - 1,
      parts.day ?? 1,
      parts.hour ?? 0,
      parts.minute ?? 0,
      parts.second ?? 0,
    )
    instant = asUtc(wall) - (shown - instant)
  }
  return instant
}

function parseDuration(value: string): number {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim())
  if (!match) return 0
  const [, sign, weeks, days, hours, minutes, seconds] = match
  const ms =
    Number(weeks ?? 0) * 7 * DAY_MS +
    Number(days ?? 0) * DAY_MS +
    Number(hours ?? 0) * 3_600_000 +
    Number(minutes ?? 0) * 60_000 +
    Number(seconds ?? 0) * 1000
  return sign === '-' ? -ms : ms
}

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'
  interval: number
  count: number | null
  until: number | null
  /** Weekdays as 0..6 (Sunday first), each optionally with an ordinal such as 2 or -1. */
  byDay: { weekday: number; ordinal: number | null }[]
  byMonthDay: number[]
}

function parseRule(value: string, zone: string | null): Rule | null {
  const fields: Record<string, string> = {}
  for (const part of value.split(';')) {
    const [key, fieldValue] = part.split('=')
    if (key && fieldValue !== undefined) fields[key.toUpperCase()] = fieldValue
  }
  const freq = fields.FREQ
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null
  const until = fields.UNTIL ? parseWallTime(fields.UNTIL) : null
  return {
    freq,
    interval: Math.max(1, Number(fields.INTERVAL ?? 1) || 1),
    count: fields.COUNT ? Number(fields.COUNT) : null,
    // A date-only UNTIL includes that whole day.
    until: until ? toInstant(until.wall, zone, until.utc) + (until.dateOnly ? DAY_MS - 1 : 0) : null,
    byDay: (fields.BYDAY ?? '')
      .split(',')
      .map((token) => /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(token.trim().toUpperCase()))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => ({ weekday: WEEKDAYS.indexOf(match[2] ?? ''), ordinal: match[1] ? Number(match[1]) : null })),
    byMonthDay: (fields.BYMONTHDAY ?? '')
      .split(',')
      .map(Number)
      .filter((day) => Number.isInteger(day) && day !== 0),
  }
}

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate()

/** The days of one month selected by BYDAY / BYMONTHDAY, or the start day when neither is given. */
function monthDays(rule: Rule, year: number, month: number, startDay: number): number[] {
  const last = daysInMonth(year, month)
  const days = new Set<number>()
  for (const day of rule.byMonthDay) {
    const resolved = day > 0 ? day : last + 1 + day
    if (resolved >= 1 && resolved <= last) days.add(resolved)
  }
  for (const { weekday, ordinal } of rule.byDay) {
    const matching: number[] = []
    for (let day = 1; day <= last; day++) {
      if (new Date(Date.UTC(year, month - 1, day)).getUTCDay() === weekday) matching.push(day)
    }
    if (ordinal === null) matching.forEach((day) => days.add(day))
    else {
      const picked = ordinal > 0 ? matching[ordinal - 1] : matching[matching.length + ordinal]
      if (picked !== undefined) days.add(picked)
    }
  }
  if (days.size === 0 && startDay <= last) days.add(startDay)
  return [...days].sort((a, b) => a - b)
}

/** Every start time the rule produces, as wall-clock times in the event's own zone, in order. */
function* occurrences(start: WallTime, rule: Rule): Generator<WallTime> {
  const time = { hour: start.hour, minute: start.minute, second: start.second }
  const origin = Date.UTC(start.year, start.month - 1, start.day)
  const fromDay = (dayMs: number): WallTime => {
    const date = new Date(dayMs)
    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), ...time }
  }

  if (rule.freq === 'DAILY') {
    for (let step = 0; ; step++) yield fromDay(origin + step * rule.interval * DAY_MS)
  }
  if (rule.freq === 'WEEKLY') {
    const weekdays = rule.byDay.length > 0 ? rule.byDay.map((entry) => entry.weekday) : [new Date(origin).getUTCDay()]
    const weekStart = origin - new Date(origin).getUTCDay() * DAY_MS
    for (let week = 0; ; week += rule.interval) {
      for (const weekday of [...new Set(weekdays)].sort((a, b) => a - b)) {
        const day = weekStart + (week * 7 + weekday) * DAY_MS
        if (day >= origin) yield fromDay(day)
      }
    }
  }
  if (rule.freq === 'MONTHLY') {
    for (let step = 0; ; step += rule.interval) {
      const index = start.month - 1 + step
      const year = start.year + Math.floor(index / 12)
      const month = (index % 12) + 1
      for (const day of monthDays(rule, year, month, start.day)) {
        if (Date.UTC(year, month - 1, day) >= origin) yield { year, month, day, ...time }
      }
    }
  }
  for (let step = 0; ; step += rule.interval) {
    const year = start.year + step
    if (start.day <= daysInMonth(year, start.month)) yield { year, month: start.month, day: start.day, ...time }
  }
}

function findCallLink(...sources: (string | null | undefined)[]): string | null {
  for (const source of sources) {
    const match = source ? CALL_LINK.exec(source) : null
    if (match) return match[0]
  }
  return null
}

/**
 * Reads an iCalendar feed and returns the events that overlap `[from, to)`, with repeating
 * events expanded into their individual occurrences.
 */
export function parseIcs(text: string, range: { from: number; to: number }): CalendarEvent[] {
  const blocks: Property[][] = []
  let current: Property[] | null = null
  for (const line of unfold(text)) {
    if (/^BEGIN:VEVENT$/i.test(line)) current = []
    else if (/^END:VEVENT$/i.test(line)) {
      if (current) blocks.push(current)
      current = null
    } else if (current) {
      const property = parseProperty(line)
      if (property) current.push(property)
    }
  }

  const get = (block: Property[], name: string): Property | undefined => block.find((property) => property.name === name)
  const instantOf = (property: Property | undefined): number | null => {
    const parsed = property ? parseWallTime(property.value) : null
    return parsed && property ? toInstant(parsed.wall, property.params.TZID ?? null, parsed.utc) : null
  }

  // An event with a RECURRENCE-ID replaces one occurrence of the series that shares its UID.
  const replaced = new Map<string, Set<number>>()
  for (const block of blocks) {
    const original = instantOf(get(block, 'RECURRENCE-ID'))
    const uid = get(block, 'UID')?.value
    if (original !== null && uid) {
      if (!replaced.has(uid)) replaced.set(uid, new Set())
      replaced.get(uid)?.add(original)
    }
  }

  const events: CalendarEvent[] = []
  for (const block of blocks) {
    const startProperty = get(block, 'DTSTART')
    const start = startProperty ? parseWallTime(startProperty.value) : null
    if (!startProperty || !start) continue
    if (get(block, 'STATUS')?.value.toUpperCase() === 'CANCELLED') continue

    const zone = startProperty.params.TZID ?? null
    const firstStart = toInstant(start.wall, zone, start.utc)
    const explicitEnd = instantOf(get(block, 'DTEND'))
    const durationProperty = get(block, 'DURATION')
    const duration =
      explicitEnd !== null
        ? explicitEnd - firstStart
        : durationProperty
          ? parseDuration(durationProperty.value)
          : start.dateOnly
            ? DAY_MS
            : 0

    const uid = get(block, 'UID')?.value ?? `${firstStart}`
    const location = unescapeText(get(block, 'LOCATION')?.value ?? '').trim()
    const description = unescapeText(get(block, 'DESCRIPTION')?.value ?? '')
    const people = block
      .filter((property) => property.name === 'ATTENDEE')
      .map((property) => {
        const address = property.value.replace(/^mailto:/i, '').trim()
        const email = /^[^\s@]+@[^\s@]+$/.test(address) ? address.toLowerCase() : null
        return { name: property.params.CN?.trim() || address, email }
      })
      .filter((person) => person.name)
    const attendees = people.map((person) => person.name)
    const base = {
      title: unescapeText(get(block, 'SUMMARY')?.value ?? '').trim() || 'Untitled event',
      allDay: start.dateOnly,
      location: location || null,
      meetingUrl: findCallLink(
        location,
        get(block, 'URL')?.value,
        get(block, 'X-GOOGLE-CONFERENCE')?.value,
        get(block, 'X-MICROSOFT-SKYPETEAMSMEETINGURL')?.value,
        description,
      ),
      attendees: [...new Set(attendees)],
      people: people.filter((person, index) => people.findIndex((other) => other.name === person.name) === index),
    }
    const add = (startAt: number): void => {
      const endAt = startAt + duration
      if (endAt > range.from && startAt < range.to) {
        events.push({ id: `${uid}@${startAt}`, startAt, endAt, ...base })
      }
    }

    const ruleProperty = get(block, 'RRULE')
    const rule = ruleProperty && !get(block, 'RECURRENCE-ID') ? parseRule(ruleProperty.value, zone) : null
    if (!rule) {
      add(firstStart)
      continue
    }

    const excluded = new Set<number>(replaced.get(uid) ?? [])
    for (const property of block.filter((candidate) => candidate.name === 'EXDATE')) {
      for (const value of property.value.split(',')) {
        const parsed = parseWallTime(value)
        if (parsed) excluded.add(toInstant(parsed.wall, property.params.TZID ?? zone, parsed.utc))
      }
    }
    let produced = 0
    for (const wall of occurrences(start.wall, rule)) {
      if (++produced > MAX_OCCURRENCES) break
      if (rule.count !== null && produced > rule.count) break
      const startAt = toInstant(wall, zone, start.utc)
      if (startAt >= range.to || (rule.until !== null && startAt > rule.until)) break
      if (!excluded.has(startAt)) add(startAt)
    }
  }
  return events.sort((a, b) => a.startAt - b.startAt)
}
