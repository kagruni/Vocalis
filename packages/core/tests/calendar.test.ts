import { describe, expect, it } from 'vitest'
import { currentEvent, eventsStartingSoon, upcomingEvents } from '../src/calendar'
import type { CalendarEvent } from '../src/types'

const MINUTE = 60_000
const NOW = Date.UTC(2026, 5, 15, 10)

function event(id: string, startOffsetMin: number, lengthMin: number, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    title: id,
    startAt: NOW + startOffsetMin * MINUTE,
    endAt: NOW + (startOffsetMin + lengthMin) * MINUTE,
    allDay: false,
    location: null,
    meetingUrl: null,
    attendees: [],
    ...extra,
  }
}

describe('calendar matching', () => {
  const call = 'https://meet.google.com/abc-defg-hij'
  const events = [
    event('holiday', -600, 24 * 60, { allDay: true }),
    event('finished', -90, 30),
    event('standup', -10, 30),
    event('review', 3, 30, { meetingUrl: call }),
    event('lunch', 120, 60),
    event('next week', 8 * 24 * 60, 30),
  ]

  it('lists timed events that have not ended, within the horizon', () => {
    expect(upcomingEvents(events, NOW).map((e) => e.id)).toEqual(['standup', 'review', 'lunch'])
    expect(upcomingEvents(events, NOW, 60 * MINUTE).map((e) => e.id)).toEqual(['standup', 'review'])
  })

  it('prefers an event with a call link when deciding what is on now, counting early joiners', () => {
    expect(currentEvent(events, NOW)?.id).toBe('review')
    expect(currentEvent(events.filter((e) => e.id !== 'review'), NOW)?.id).toBe('standup')
    expect(currentEvent([event('later', 30, 30)], NOW)).toBeNull()
  })

  it('finds calls about to start', () => {
    expect(eventsStartingSoon(events, NOW, 5 * MINUTE).map((e) => e.id)).toEqual(['review'])
    expect(eventsStartingSoon(events, NOW, MINUTE)).toEqual([])
  })
})
