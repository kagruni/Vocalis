import type { CalendarEvent } from '../types'

const DAY_MS = 86_400_000
/** An event counts as "now" slightly before its start, because people join early. */
const EARLY_JOIN_MS = 5 * 60_000

// Which calendar events matter at a given moment. Where the events come from (iCalendar feeds
// on desktop, the device calendar on a phone) is up to each app. `events` is sorted by start.

/** Timed events that have not finished yet and start within `horizonMs`. */
export function upcomingEvents(events: CalendarEvent[], now: number, horizonMs: number = 7 * DAY_MS): CalendarEvent[] {
  return events.filter((event) => !event.allDay && event.endAt > now && event.startAt < now + horizonMs)
}

/** The event the user is most plausibly in right now: one that has a call link, else the latest to start. */
export function currentEvent(events: CalendarEvent[], now: number): CalendarEvent | null {
  const live = events.filter((event) => !event.allDay && event.startAt - EARLY_JOIN_MS <= now && event.endAt > now)
  return live.filter((event) => event.meetingUrl).at(-1) ?? live.at(-1) ?? null
}

/** Events with a call link that begin within the next `withinMs`. */
export function eventsStartingSoon(events: CalendarEvent[], now: number, withinMs: number): CalendarEvent[] {
  return events.filter(
    (event) => !event.allDay && event.meetingUrl && event.startAt > now - 30_000 && event.startAt <= now + withinMs,
  )
}
