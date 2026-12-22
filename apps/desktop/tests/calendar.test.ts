import { describe, expect, it } from 'vitest'
import { parseIcs } from '../src/main/calendar/ics'
import { CalendarService, normalizeFeedUrl } from '../src/main/calendar/service'

const utc = (iso: string): number => new Date(iso).getTime()
const YEAR = { from: utc('2026-01-01T00:00:00Z'), to: utc('2027-01-01T00:00:00Z') }

const calendar = (...events: string[]): string =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.map((event) => `BEGIN:VEVENT\n${event}\nEND:VEVENT`), 'END:VCALENDAR'].join('\r\n')

const starts = (text: string, range = YEAR): string[] => parseIcs(text, range).map((event) => new Date(event.startAt).toISOString())

describe('parseIcs', () => {
  it('reads a plain UTC event with its details', () => {
    const [event] = parseIcs(
      calendar(
        [
          'UID:abc-1',
          'SUMMARY:Design review\\, part 2',
          'DTSTART:20260615T140000Z',
          'DTEND:20260615T150000Z',
          'LOCATION:Room 4',
          'DESCRIPTION:Agenda:\\n- palette\\nJoin: https://meet.google.com/abc-defg-hij',
          'ATTENDEE;CN="Lovelace, Ada";ROLE=REQ-PARTICIPANT:mailto:ada@example.com',
          'ATTENDEE:mailto:sam@example.com',
        ].join('\n'),
      ),
      YEAR,
    )
    expect(event).toEqual({
      id: `abc-1@${utc('2026-06-15T14:00:00Z')}`,
      title: 'Design review, part 2',
      startAt: utc('2026-06-15T14:00:00Z'),
      endAt: utc('2026-06-15T15:00:00Z'),
      allDay: false,
      location: 'Room 4',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      attendees: ['Lovelace, Ada', 'sam@example.com'],
      people: [
        { name: 'Lovelace, Ada', email: 'ada@example.com' },
        { name: 'sam@example.com', email: 'sam@example.com' },
      ],
    })
  })

  it('joins folded lines', () => {
    const text = calendar('UID:f\nSUMMARY:A very long\n  title that wraps\nDTSTART:20260615T140000Z')
    expect(parseIcs(text, YEAR)[0]?.title).toBe('A very long title that wraps')
  })

  it('applies the event’s time zone, across daylight saving', () => {
    const summer = calendar('UID:s\nDTSTART;TZID=Europe/Berlin:20260615T100000\nDTEND;TZID=Europe/Berlin:20260615T110000')
    const winter = calendar('UID:w\nDTSTART;TZID=Europe/Berlin:20260115T100000')
    expect(starts(summer)).toEqual(['2026-06-15T08:00:00.000Z'])
    expect(starts(winter)).toEqual(['2026-01-15T09:00:00.000Z'])
    expect(parseIcs(summer, YEAR)[0]?.endAt).toBe(utc('2026-06-15T09:00:00Z'))
  })

  it('understands the zone names Outlook writes', () => {
    const text = calendar('UID:o\nDTSTART;TZID=W. Europe Standard Time:20260615T100000')
    expect(starts(text)).toEqual(['2026-06-15T08:00:00.000Z'])
  })

  it('treats a date without a time as an all-day event', () => {
    const [event] = parseIcs(calendar('UID:d\nSUMMARY:Offsite\nDTSTART;VALUE=DATE:20260615'), YEAR)
    expect(event?.allDay).toBe(true)
    expect(event!.endAt - event!.startAt).toBe(86_400_000)
  })

  it('uses a duration when there is no end', () => {
    const [event] = parseIcs(calendar('UID:p\nDTSTART:20260615T140000Z\nDURATION:PT1H30M'), YEAR)
    expect(event!.endAt - event!.startAt).toBe(90 * 60_000)
  })

  it('finds the call link wherever it was put', () => {
    const link = (extra: string): string | null | undefined =>
      parseIcs(calendar(`UID:l\nDTSTART:20260615T140000Z\n${extra}`), YEAR)[0]?.meetingUrl
    expect(link('LOCATION:https://zoom.us/j/123456789?pwd=abc')).toBe('https://zoom.us/j/123456789?pwd=abc')
    expect(link('X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/19%3ameeting')).toBe(
      'https://teams.microsoft.com/l/meetup-join/19%3ameeting',
    )
    expect(link('DESCRIPTION:See https://example.com/agenda for the agenda')).toBeNull()
  })

  it('skips cancelled events and those outside the range', () => {
    const text = calendar(
      'UID:c\nDTSTART:20260615T140000Z\nSTATUS:CANCELLED',
      'UID:old\nDTSTART:20250615T140000Z',
      'UID:ok\nDTSTART:20260615T160000Z',
    )
    expect(parseIcs(text, YEAR).map((event) => event.id.split('@')[0])).toEqual(['ok'])
  })

  it('expands a weekly series on several weekdays, keeping local time across a clock change', () => {
    // Mondays and Wednesdays at 09:00 Berlin time, over the end of summer time (25 October 2026).
    const text = calendar('UID:w\nDTSTART;TZID=Europe/Berlin:20261019T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=5')
    expect(starts(text)).toEqual([
      '2026-10-19T07:00:00.000Z',
      '2026-10-21T07:00:00.000Z',
      '2026-10-26T08:00:00.000Z',
      '2026-10-28T08:00:00.000Z',
      '2026-11-02T08:00:00.000Z',
    ])
  })

  it('honours the interval and the end date', () => {
    const text = calendar('UID:b\nDTSTART:20260601T100000Z\nRRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20260701T000000Z')
    expect(starts(text)).toEqual(['2026-06-01T10:00:00.000Z', '2026-06-15T10:00:00.000Z', '2026-06-29T10:00:00.000Z'])
  })

  it('leaves out excluded dates, which still count toward the total', () => {
    const text = calendar('UID:x\nDTSTART:20260601T100000Z\nRRULE:FREQ=DAILY;COUNT=4\nEXDATE:20260602T100000Z,20260603T100000Z')
    expect(starts(text)).toEqual(['2026-06-01T10:00:00.000Z', '2026-06-04T10:00:00.000Z'])
  })

  it('expands monthly rules by weekday position and by day of month', () => {
    const secondTuesday = calendar('UID:m\nDTSTART:20260113T150000Z\nRRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=3')
    expect(starts(secondTuesday)).toEqual(['2026-01-13T15:00:00.000Z', '2026-02-10T15:00:00.000Z', '2026-03-10T15:00:00.000Z'])

    const lastFriday = calendar('UID:lf\nDTSTART:20260130T150000Z\nRRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=2')
    expect(starts(lastFriday)).toEqual(['2026-01-30T15:00:00.000Z', '2026-02-27T15:00:00.000Z'])

    // The 31st does not exist in every month; those months are skipped.
    const thirtyFirst = calendar('UID:t\nDTSTART:20260131T120000Z\nRRULE:FREQ=MONTHLY;COUNT=3')
    expect(starts(thirtyFirst)).toEqual(['2026-01-31T12:00:00.000Z', '2026-03-31T12:00:00.000Z', '2026-05-31T12:00:00.000Z'])
  })

  it('lets a moved occurrence replace the one in the series', () => {
    const text = calendar(
      'UID:r\nSUMMARY:Standup\nDTSTART:20260601T090000Z\nRRULE:FREQ=DAILY;COUNT=3',
      'UID:r\nSUMMARY:Standup (moved)\nRECURRENCE-ID:20260602T090000Z\nDTSTART:20260602T130000Z',
    )
    expect(parseIcs(text, YEAR).map((event) => [event.title, new Date(event.startAt).toISOString()])).toEqual([
      ['Standup', '2026-06-01T09:00:00.000Z'],
      ['Standup (moved)', '2026-06-02T13:00:00.000Z'],
      ['Standup', '2026-06-03T09:00:00.000Z'],
    ])
  })

  it('only returns the occurrences of an endless series that fall in range', () => {
    const text = calendar('UID:e\nDTSTART:20200106T090000Z\nRRULE:FREQ=WEEKLY')
    const week = { from: utc('2026-06-15T00:00:00Z'), to: utc('2026-06-22T00:00:00Z') }
    expect(starts(text, week)).toEqual(['2026-06-15T09:00:00.000Z'])
  })

  it('ignores text that is not a calendar', () => {
    expect(parseIcs('<html>Sign in</html>', YEAR)).toEqual([])
  })
})

describe('CalendarService', () => {
  const NOW = utc('2026-06-15T13:58:00Z')
  const feed = calendar(
    'UID:past\nSUMMARY:Earlier\nDTSTART:20260615T090000Z\nDTEND:20260615T100000Z',
    'UID:now\nSUMMARY:Standup\nDTSTART:20260615T140000Z\nDTEND:20260615T143000Z\nLOCATION:https://meet.google.com/aaa-bbbb-ccc\nATTENDEE;CN=Priya:mailto:p@example.com',
    'UID:overlap\nSUMMARY:Focus block\nDTSTART:20260615T133000Z\nDTEND:20260615T160000Z',
    'UID:later\nSUMMARY:Review\nDTSTART:20260616T100000Z\nDTEND:20260616T110000Z',
    'UID:day\nSUMMARY:Holiday\nDTSTART;VALUE=DATE:20260615',
  )

  function setup(feeds: Record<string, string | Error>) {
    const fetched: string[] = []
    const service = new CalendarService({
      feeds: () => Object.keys(feeds),
      fetchText: async (url) => {
        fetched.push(url)
        // The service hands over the normalised address; look the feed up by that.
        const key = Object.keys(feeds).find((candidate) => normalizeFeedUrl(candidate) === url)
        const body = key === undefined ? undefined : feeds[key]
        if (body instanceof Error || body === undefined) throw body ?? new Error('not found')
        return body
      },
      now: () => NOW,
    })
    return { service, fetched }
  }

  it('lists what is coming up, without all-day or finished events', async () => {
    const { service } = setup({ 'https://cal.test/a.ics': feed })
    expect(await service.refresh()).toEqual({ ok: true, detail: '5 events in the next two weeks' })
    expect(service.upcoming().map((event) => event.title)).toEqual(['Focus block', 'Standup', 'Review'])
  })

  it('picks the event with a call link as the current one, a little before it starts', async () => {
    const { service } = setup({ 'https://cal.test/a.ics': feed })
    await service.refresh()
    expect(service.current()).toMatchObject({ title: 'Standup', attendees: ['Priya'] })
    expect(service.startingSoon(5 * 60_000).map((event) => event.title)).toEqual(['Standup'])
    expect(service.startingSoon(60_000)).toEqual([])
    expect(service.find(service.current()!.id)?.title).toBe('Standup')
    expect(service.find('missing')).toBeNull()
  })

  it('accepts webcal addresses and merges several calendars', async () => {
    const other = calendar('UID:x\nSUMMARY:Dentist\nDTSTART:20260615T170000Z\nDTEND:20260615T180000Z')
    const { service, fetched } = setup({ 'https://cal.test/a.ics': feed, 'webcal://cal.test/b.ics': other })
    await service.refresh()
    expect(fetched).toContain('https://cal.test/b.ics')
    expect(service.upcoming().map((event) => event.title)).toContain('Dentist')
  })

  it('reports a calendar that cannot be read but keeps the others', async () => {
    const { service } = setup({ 'https://cal.test/a.ics': feed, 'https://cal.test/broken.ics': new Error('the calendar server answered 404') })
    const result = await service.refresh()
    expect(result.ok).toBe(false)
    expect(result.detail).toBe('1 of 2 calendars could not be read: the calendar server answered 404')
    expect(service.upcoming()).toHaveLength(3)
  })

  it('rejects things that are not web addresses', async () => {
    expect(normalizeFeedUrl(' webcal://example.com/a.ics ')).toBe('https://example.com/a.ics')
    expect(normalizeFeedUrl('file:///etc/passwd')).toBeNull()
    expect(normalizeFeedUrl('not a url')).toBeNull()
    const { service } = setup({ 'file:///etc/passwd': 'x' })
    expect((await service.refresh()).detail).toContain('that is not a web address')
  })

  it('is empty with no calendars', async () => {
    const { service } = setup({})
    expect(await service.refresh()).toEqual({ ok: true, detail: 'No calendars added' })
    expect(service.current()).toBeNull()
  })
})
