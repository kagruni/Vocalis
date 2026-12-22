import { upcomingEvents } from '@undertone/core/calendar'
import type { CalendarEvent } from '@undertone/core/types'

// Turning the phone calendar's events (expo-calendar: EventKit on iOS, CalendarContract on
// Android) into the shared `CalendarEvent`, and choosing which ones get a "Take notes?" reminder.
// Pure, so it runs under Node in the tests.

export interface RawCalendarEvent {
  id: string
  title?: string | null
  startDate: string | Date
  endDate: string | Date
  allDay?: boolean
  location?: string | null
  notes?: string | null
  url?: string | null
  /** `canceled` events are dropped. */
  status?: string | null
}

export interface RawAttendee {
  name?: string | null
  /** Android. */
  email?: string | null
  /** iOS: often `mailto:…`. */
  url?: string | null
  isCurrentUser?: boolean | null
  status?: string | null
}

const CALL_LINK =
  /\bhttps?:\/\/(?:[\w-]+\.)*(?:zoom\.us|zoom\.com|zoomgov\.com|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com|gotomeeting\.com|meet\.goto\.com|chime\.aws|around\.co|meet\.jit\.si|bluejeans\.com|facetime\.apple\.com|discord\.gg|app\.slack\.com\/huddle)\/[^\s<>"')\]]*/i

/** A video-call link in any of these texts, if there is one. */
export function findMeetingUrl(...texts: (string | null | undefined)[]): string | null {
  for (const text of texts) {
    const match = text ? CALL_LINK.exec(text) : null
    if (match) return match[0].replace(/[.,;]+$/, '')
  }
  return null
}

const time = (value: string | Date): number => (value instanceof Date ? value.getTime() : Date.parse(value))

function attendeeEmail(attendee: RawAttendee): string | null {
  const email = attendee.email?.trim() || attendee.url?.replace(/^mailto:/i, '').trim() || ''
  return /^[^\s@]+@[^\s@]+$/.test(email) ? email.toLowerCase() : null
}

export function toCalendarEvent(raw: RawCalendarEvent, attendees: RawAttendee[] = []): CalendarEvent | null {
  const startAt = time(raw.startDate)
  const endAt = time(raw.endDate)
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || raw.status === 'canceled') return null
  // Everyone but the user, and nobody who said no.
  const people = attendees
    .filter((attendee) => !attendee.isCurrentUser && attendee.status !== 'declined')
    .map((attendee) => {
      const email = attendeeEmail(attendee)
      const name = attendee.name?.trim() || email || ''
      return { name, email }
    })
    .filter((person) => person.name)
  return {
    id: raw.id,
    title: raw.title?.trim() || 'Untitled event',
    startAt,
    endAt,
    allDay: raw.allDay === true,
    location: raw.location?.trim() || null,
    meetingUrl: findMeetingUrl(raw.url, raw.location, raw.notes),
    attendees: people.map((person) => person.name),
    people,
  }
}

/** Events worth a "Take notes?" reminder: timed, in person (no call link), starting within `horizonMs`. */
export function reminderEvents(events: CalendarEvent[], now: number, horizonMs: number): { id: string; title: string; startAt: number }[] {
  return upcomingEvents(events, now, horizonMs)
    .filter((event) => event.startAt > now && !event.meetingUrl && event.endAt - event.startAt >= 10 * 60_000 && event.endAt - event.startAt <= 8 * 3_600_000)
    .map((event) => ({ id: event.id, title: event.title, startAt: event.startAt }))
}
