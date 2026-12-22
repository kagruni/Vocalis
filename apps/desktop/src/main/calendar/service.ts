import { currentEvent, eventsStartingSoon, upcomingEvents } from '@undertone/core/calendar'
import { describeError } from '@undertone/core/providers'
import type { CalendarEvent } from '@undertone/core/types'
import { parseIcs } from './ics'

export interface CalendarServiceDeps {
  feeds(): string[]
  fetchText?(url: string): Promise<string>
  now?: () => number
}

const DAY_MS = 86_400_000
/** How much of the calendar is kept in memory. */
const LOOK_BACK_MS = DAY_MS
const LOOK_AHEAD_MS = 14 * DAY_MS

async function download(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'follow' })
  if (!response.ok) throw new Error(`the calendar server answered ${response.status}`)
  return response.text()
}

/** `webcal://` is how calendar apps advertise a feed; it is plain HTTPS underneath. */
export function normalizeFeedUrl(input: string): string | null {
  const trimmed = input.trim().replace(/^webcal:\/\//i, 'https://')
  try {
    const url = new URL(trimmed)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

/**
 * Keeps the next two weeks of the user's calendar in memory, read from the private iCalendar
 * feeds they have added. Used to title meetings, list who is in them, and offer to take notes.
 */
export class CalendarService {
  private events: CalendarEvent[] = []
  private readonly fetchText: (url: string) => Promise<string>
  private readonly now: () => number

  constructor(private readonly deps: CalendarServiceDeps) {
    this.fetchText = deps.fetchText ?? download
    this.now = deps.now ?? Date.now
  }

  /** Re-reads every feed. Feeds that fail are reported but do not discard the ones that worked. */
  async refresh(): Promise<{ ok: boolean; detail: string }> {
    const feeds = this.deps.feeds()
    if (feeds.length === 0) {
      this.events = []
      return { ok: true, detail: 'No calendars added' }
    }
    const now = this.now()
    const range = { from: now - LOOK_BACK_MS, to: now + LOOK_AHEAD_MS }
    const merged = new Map<string, CalendarEvent>()
    const failures: string[] = []
    await Promise.all(
      feeds.map(async (feed) => {
        const url = normalizeFeedUrl(feed)
        try {
          if (!url) throw new Error('that is not a web address')
          for (const event of parseIcs(await this.fetchText(url), range)) merged.set(event.id, event)
        } catch (error) {
          failures.push(describeError(error))
        }
      }),
    )
    if (failures.length < feeds.length) this.events = [...merged.values()].sort((a, b) => a.startAt - b.startAt)
    if (failures.length > 0) {
      return { ok: false, detail: `${failures.length} of ${feeds.length} calendars could not be read: ${failures[0]}` }
    }
    return { ok: true, detail: `${this.events.length} events in the next two weeks` }
  }

  /** Timed events that have not finished yet and start within `horizonMs`. */
  upcoming(horizonMs?: number): CalendarEvent[] {
    return upcomingEvents(this.events, this.now(), horizonMs)
  }

  /** The event the user is most plausibly in right now: one that has a call link, else the latest to start. */
  current(): CalendarEvent | null {
    return currentEvent(this.events, this.now())
  }

  /** Every event in memory: from a day ago to two weeks ahead. */
  all(): CalendarEvent[] {
    return this.events
  }

  find(id: string): CalendarEvent | null {
    return this.events.find((event) => event.id === id) ?? null
  }

  /** Events with a call link that begin within the next `withinMs`. */
  startingSoon(withinMs: number): CalendarEvent[] {
    return eventsStartingSoon(this.events, this.now(), withinMs)
  }
}
