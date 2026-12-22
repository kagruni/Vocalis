import type { CalendarEvent } from '../types'
import { parseCallUrl, type CallService } from './callLinks'

/** People join a little early and overrun; an event counts this far either side of its times. */
const EARLY_MS = 10 * 60_000
const LATE_MS = 15 * 60_000

/** What is known about a call when looking for its calendar event. */
export interface CallForMatching {
  service: CallService | null
  code: string | null
}

/**
 * The calendar event a call belongs to. A meeting code in the call that matches the code in an
 * event's call link settles it, at any time of day. Otherwise it is the event on now (allowing
 * for joining early and running late) with a link to the same service, else any event on now
 * with a call link, else any timed event on now. The one closest to its start wins.
 */
export function matchCallToEvent(call: CallForMatching, events: CalendarEvent[], now: number): CalendarEvent | null {
  const timed = events.filter((event) => !event.allDay)
  if (call.service && call.code) {
    const byCode = timed.find((event) => {
      const link = event.meetingUrl ? parseCallUrl(event.meetingUrl) : null
      return link?.service === call.service && link.code === call.code
    })
    if (byCode) return byCode
  }
  /** An event whose link names another meeting on the same service is not this call. */
  const otherMeeting = (event: CalendarEvent): boolean => {
    if (!call.service || !call.code || !event.meetingUrl) return false
    const link = parseCallUrl(event.meetingUrl)
    return link?.service === call.service && link.code !== call.code
  }
  const live = timed
    .filter((event) => event.startAt - EARLY_MS <= now && event.endAt + LATE_MS > now && !otherMeeting(event))
    .sort((a, b) => Math.abs(a.startAt - now) - Math.abs(b.startAt - now))
  const sameService = call.service
    ? live.find((event) => (event.meetingUrl ? parseCallUrl(event.meetingUrl)?.service === call.service : false))
    : undefined
  return sameService ?? live.find((event) => event.meetingUrl) ?? live[0] ?? null
}
