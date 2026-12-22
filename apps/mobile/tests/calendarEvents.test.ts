import { describe, expect, it } from 'vitest'
import { findMeetingUrl, reminderEvents, toCalendarEvent } from '../src/lib/meetings/calendarEvents'

const NOW = Date.UTC(2026, 11, 2, 9, 0)
const HOUR = 3_600_000

describe('phone calendar events', () => {
  it('finds call links wherever the invite puts them', () => {
    expect(findMeetingUrl(null, 'Room 4', 'Join: https://us02web.zoom.us/j/123?pwd=abc.')).toBe('https://us02web.zoom.us/j/123?pwd=abc')
    expect(findMeetingUrl('https://meet.google.com/abc-defg-hij')).toBe('https://meet.google.com/abc-defg-hij')
    expect(findMeetingUrl('see https://teams.microsoft.com/l/meetup-join/x')).toBe('https://teams.microsoft.com/l/meetup-join/x')
    expect(findMeetingUrl('https://example.com/agenda', 'Café on Main St')).toBeNull()
  })

  it('maps EventKit and CalendarContract events, keeping invitees but not the user or those who declined', () => {
    const event = toCalendarEvent(
      { id: 'e1', title: ' Roof visit ', startDate: new Date(NOW).toISOString(), endDate: new Date(NOW + HOUR), allDay: false, location: '12 Main St', notes: '' },
      [
        { name: 'Ana Kovac', url: 'mailto:Ana@Example.com' },
        { name: 'Me', email: 'me@example.com', isCurrentUser: true },
        { name: '', email: 'jo@example.com' },
        { name: 'Sam', email: 'sam@example.com', status: 'declined' },
      ],
    )
    expect(event).toEqual({
      id: 'e1',
      title: 'Roof visit',
      startAt: NOW,
      endAt: NOW + HOUR,
      allDay: false,
      location: '12 Main St',
      meetingUrl: null,
      attendees: ['Ana Kovac', 'jo@example.com'],
      people: [
        { name: 'Ana Kovac', email: 'ana@example.com' },
        { name: 'jo@example.com', email: 'jo@example.com' },
      ],
    })
    expect(toCalendarEvent({ id: 'x', startDate: 'not a date', endDate: 'x' })).toBeNull()
    expect(toCalendarEvent({ id: 'x', startDate: new Date(NOW), endDate: new Date(NOW + HOUR), status: 'canceled' })).toBeNull()
    expect(toCalendarEvent({ id: 'x', title: '', startDate: new Date(NOW), endDate: new Date(NOW + HOUR) })?.title).toBe('Untitled event')
  })

  it('reminds about in-person events that start later, not calls, all-day events or odd lengths', () => {
    const at = (id: string, start: number, length: number, extra: object = {}) =>
      toCalendarEvent({ id, title: id, startDate: new Date(NOW + start), endDate: new Date(NOW + start + length), ...extra })!
    const events = [
      at('in-person', HOUR, HOUR),
      at('call', 2 * HOUR, HOUR, { location: 'https://zoom.us/j/1' }),
      at('all-day', 0, 24 * HOUR, { allDay: true }),
      at('started', -10 * 60_000, HOUR),
      at('blip', 3 * HOUR, 5 * 60_000),
      at('far', 40 * HOUR, HOUR),
    ]
    expect(reminderEvents(events, NOW, 36 * HOUR)).toEqual([{ id: 'in-person', title: 'in-person', startAt: NOW + HOUR }])
  })
})
