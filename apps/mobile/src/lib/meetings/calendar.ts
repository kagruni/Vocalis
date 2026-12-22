import { currentEvent } from '@undertone/core/calendar'
import type { CalendarEvent } from '@undertone/core/types'
import * as Calendar from 'expo-calendar'
import { UndertoneMeeting } from '../../../modules/undertone-meeting'
import { reminderEvents, toCalendarEvent, type RawAttendee, type RawCalendarEvent } from './calendarEvents'

// The phone's calendar, read through expo-calendar (EventKit / CalendarContract). Read only: the
// app never asks to write to it. Nothing read here leaves the phone except, for a meeting filed
// under an event, its title and attendees' names in the notes prompt.

export type CalendarAccess = 'granted' | 'ask' | 'blocked' | 'unavailable'

/** How far ahead start-of-event reminders are scheduled; the app reschedules whenever it opens. */
const REMINDER_HORIZON_MS = 36 * 3_600_000

function toAccess(response: { granted: boolean; canAskAgain: boolean }): CalendarAccess {
  if (response.granted) return 'granted'
  return response.canAskAgain ? 'ask' : 'blocked'
}

export async function calendarAccess(): Promise<CalendarAccess> {
  try {
    return toAccess(await Calendar.getCalendarPermissions())
  } catch {
    return 'unavailable'
  }
}

export async function requestCalendarAccess(): Promise<CalendarAccess> {
  try {
    return toAccess(await Calendar.requestCalendarPermissions())
  } catch {
    return 'unavailable'
  }
}

async function attendeesOf(event: Calendar.ExpoCalendarEvent): Promise<RawAttendee[]> {
  try {
    return (await event.getAttendees()) as RawAttendee[]
  } catch {
    return []
  }
}

async function eventsBetween(from: number, to: number): Promise<Calendar.ExpoCalendarEvent[]> {
  const calendars = await Calendar.getCalendars(Calendar.EntityTypes.EVENT)
  if (calendars.length === 0) return []
  return Calendar.listEvents(calendars, new Date(from), new Date(to))
}

/** The event happening now (or starting within five minutes), with its attendees. */
export async function currentCalendarEvent(now: number = Date.now()): Promise<CalendarEvent | null> {
  if ((await calendarAccess()) !== 'granted') return null
  const raw = await eventsBetween(now - 12 * 3_600_000, now + 3_600_000)
  const events = raw
    .map((event) => toCalendarEvent(event as unknown as RawCalendarEvent))
    .filter((event): event is CalendarEvent => event !== null)
    .sort((a, b) => a.startAt - b.startAt)
  const match = currentEvent(events, now)
  if (!match) return null
  const source = raw.find((event) => event.id === match.id)
  return source ? toCalendarEvent(source as unknown as RawCalendarEvent, await attendeesOf(source)) : match
}

export async function findCalendarEvent(id: string): Promise<CalendarEvent | null> {
  if ((await calendarAccess()) !== 'granted') return null
  try {
    const event = await Calendar.ExpoCalendarEvent.get(id)
    return toCalendarEvent(event as unknown as RawCalendarEvent, await attendeesOf(event))
  } catch {
    return null
  }
}

/** Replaces the scheduled "Take notes?" reminders. Off (or no calendar access) clears them. */
export async function refreshEventReminders(enabled: boolean, now: number = Date.now()): Promise<number> {
  try {
    if (!enabled || (await calendarAccess()) !== 'granted') return await UndertoneMeeting.scheduleEventRemindersAsync([])
    const raw = await eventsBetween(now, now + REMINDER_HORIZON_MS)
    const events = raw.map((event) => toCalendarEvent(event as unknown as RawCalendarEvent)).filter((event): event is CalendarEvent => event !== null)
    return await UndertoneMeeting.scheduleEventRemindersAsync(reminderEvents(events, now, REMINDER_HORIZON_MS))
  } catch {
    return 0
  }
}
