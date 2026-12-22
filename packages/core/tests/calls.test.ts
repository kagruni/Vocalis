import { describe, expect, it } from 'vitest'
import {
  activeCalls,
  browserFromTitle,
  buildEndVotePrompt,
  endsWithSignOff,
  identifyCallApp,
  isCallEndedTitle,
  matchCallToEvent,
  parseCallTitle,
  parseCallUrl,
  parseEndVote,
  CALL_APPS,
} from '../src/calls'
import type { CalendarEvent } from '../src/types'

describe('call apps', () => {
  it('lists every call app from the plan, plus the browsers', () => {
    const ids = CALL_APPS.map((app) => app.id)
    for (const id of ['zoom', 'teams', 'slack', 'facetime', 'webex', 'discord', 'whatsapp', 'signal', 'skype', 'goto', 'ringcentral', 'around', 'tuple', 'pop', 'whereby', 'aircall', 'dialpad', 'zoho-meeting', 'bluejeans', 'chime']) {
      expect(ids).toContain(id)
    }
    for (const id of ['chrome', 'arc', 'edge', 'brave', 'firefox', 'safari', 'vivaldi', 'opera']) {
      expect(CALL_APPS.find((app) => app.id === id)?.browser).toBe(true)
    }
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('identifies macOS bundle ids, including helper processes', () => {
    expect(identifyCallApp({ bundleId: 'us.zoom.xos' }, 'darwin')?.id).toBe('zoom')
    expect(identifyCallApp({ bundleId: 'com.microsoft.teams2' }, 'darwin')?.id).toBe('teams')
    expect(identifyCallApp({ bundleId: 'com.google.Chrome.helper' }, 'darwin')?.id).toBe('chrome')
    expect(identifyCallApp({ bundleId: 'com.apple.WebKit.GPU' }, 'darwin')?.id).toBe('safari')
    expect(identifyCallApp({ bundleId: 'com.apple.VoiceMemos' }, 'darwin')).toBeNull()
  })

  it('identifies Windows executables and Store packages', () => {
    expect(identifyCallApp({ path: 'C:#Program Files#Zoom#bin#Zoom.exe' }, 'win32')?.id).toBe('zoom')
    expect(identifyCallApp({ path: 'C:\\Users\\me\\AppData\\Local\\slack\\app-4.41.0\\slack.exe' }, 'win32')?.id).toBe('slack')
    expect(identifyCallApp({ path: 'MSTeams_8wekyb3d8bbwe' }, 'win32')?.id).toBe('teams')
    expect(identifyCallApp({ name: 'msedge.exe' }, 'win32')?.id).toBe('edge')
    expect(identifyCallApp({ name: 'notepad.exe' }, 'win32')).toBeNull()
  })

  it('identifies Linux process names and application names', () => {
    expect(identifyCallApp({ name: 'zoom' }, 'linux')?.id).toBe('zoom')
    expect(identifyCallApp({ name: 'teams-for-linux' }, 'linux')?.id).toBe('teams')
    expect(identifyCallApp({ name: 'Google Chrome' }, 'linux')?.id).toBe('chrome')
    expect(identifyCallApp({ name: 'firefox-bin' }, 'linux')?.id).toBe('firefox')
    expect(identifyCallApp({ name: 'arecord' }, 'linux')).toBeNull()
  })
})

describe('call links', () => {
  it.each([
    ['https://meet.google.com/abc-defg-hij', 'meet', 'abc-defg-hij'],
    ['meet.google.com/ABC-DEFG-HIJ?authuser=1', 'meet', 'abc-defg-hij'],
    ['https://us02web.zoom.us/j/81234567890?pwd=xyz', 'zoom', '81234567890'],
    ['https://app.zoom.us/wc/81234567890/join', 'zoom', '81234567890'],
    ['https://zoom.us/my/sam.lee', 'zoom', 'sam.lee'],
    [
      'https://teams.microsoft.com/l/meetup-join/19%3ameeting_NjA2YzQ5OTQtZDk1Mi00%40thread.v2/0?context=%7b%7d',
      'teams',
      'meeting_nja2yzq5otqtzdk1mi00',
    ],
    ['https://teams.live.com/meet/9381234567890', 'teams', '9381234567890'],
    ['https://acme.webex.com/meet/sam', 'webex', 'sam'],
    ['https://whereby.com/team-standup', 'whereby', 'team-standup'],
    ['https://meet.jit.si/OurRoom', 'jitsi', 'ourroom'],
  ])('reads %s', (url, service, code) => {
    expect(parseCallUrl(url)).toEqual({ service, code })
  })

  it.each(['https://meet.google.com/', 'https://meet.google.com/landing', 'https://zoom.us/', 'https://teams.microsoft.com/v2/', 'https://example.com/j/81234567890'])(
    'ignores %s, which is not one meeting',
    (url) => {
      expect(parseCallUrl(url)).toBeNull()
    },
  )

  it.each([
    ['Meet – abc-defg-hij - Google Chrome', 'meet', 'abc-defg-hij'],
    ['Meet - abc-defg-hij — Mozilla Firefox', 'meet', 'abc-defg-hij'],
    ['(2) Meet – abc-defg-hij - Google Chrome', 'meet', 'abc-defg-hij'],
    ['Zoom Meeting - Google Chrome', 'zoom', null],
    ['Meeting with Sam Lee | Microsoft Teams - Microsoft\u200b Edge', 'teams', null],
    ['Call with Ana | Microsoft Teams', 'teams', null],
  ])('reads the title %s', (title, service, code) => {
    expect(parseCallTitle(title)).toEqual({ service, code })
  })

  it.each(['Google Meet - Google Chrome', 'Inbox (3) - sam@example.com - Gmail', 'Calendar | Microsoft Teams', 'zoom out of the map - Firefox'])(
    'does not treat %s as a call',
    (title) => {
      expect(parseCallTitle(title)).toBeNull()
    },
  )

  it('tells the browser from the title suffix', () => {
    expect(browserFromTitle('Meet – abc-defg-hij - Google Chrome')).toBe('chrome')
    expect(browserFromTitle('Meet – abc-defg-hij — Mozilla Firefox')).toBe('firefox')
    expect(browserFromTitle('Meeting | Microsoft Teams - Microsoft\u200b Edge')).toBe('edge')
    expect(browserFromTitle('Untitled')).toBeNull()
  })

  it('recognises call-ended screens', () => {
    expect(isCallEndedTitle('Meeting ended')).toBe(true)
    expect(isCallEndedTitle('You left the meeting - Google Chrome')).toBe(true)
    expect(isCallEndedTitle('Zoom Meeting')).toBe(false)
  })
})

describe('active calls', () => {
  it('counts a call app holding the microphone', () => {
    const calls = activeCalls({ holders: [{ name: 'zoom', pid: 10 }, { name: 'arecord', pid: 11 }], windows: [] }, 'linux')
    expect(calls).toEqual([
      { key: 'app:zoom', appId: 'zoom', label: 'Zoom', source: 'app', service: null, code: null, ended: false },
    ])
  })

  it('counts a browser only with a call page', () => {
    const holders = [{ name: 'chrome', pid: 20 }]
    expect(activeCalls({ holders, windows: [{ title: 'YouTube - Google Chrome', name: 'chrome' }] }, 'linux')).toEqual([])
    const calls = activeCalls({ holders, windows: [{ title: 'Meet – abc-defg-hij - Google Chrome', name: 'chrome' }] }, 'linux')
    expect(calls).toEqual([
      {
        key: 'web:meet:abc-defg-hij',
        appId: 'chrome',
        label: 'Google Meet in Chrome',
        source: 'browser',
        service: 'meet',
        code: 'abc-defg-hij',
        ended: false,
      },
    ])
  })

  it('needs the browser with the call page to be the one on the microphone', () => {
    const calls = activeCalls(
      { holders: [{ name: 'firefox' }], windows: [{ title: 'Meet – abc-defg-hij - Google Chrome', name: 'chrome' }] },
      'linux',
    )
    expect(calls).toEqual([])
  })

  it('prefers the address over the title', () => {
    const calls = activeCalls(
      { holders: [{ bundleId: 'com.google.Chrome.helper' }], windows: [{ title: 'Standup', bundleId: 'com.google.Chrome', url: 'meet.google.com/xyz-abcd-efg' }] },
      'darwin',
    )
    expect(calls.map((call) => call.key)).toEqual(['web:meet:xyz-abcd-efg'])
  })

  it('falls back to the app in front when only "microphone in use" is known', () => {
    const calls = activeCalls({ holders: null, micInUse: true, frontmost: { bundleId: 'us.zoom.xos', name: 'zoom.us' }, windows: [] }, 'darwin')
    expect(calls.map((call) => call.key)).toEqual(['app:zoom'])
    expect(activeCalls({ holders: null, micInUse: false, frontmost: { bundleId: 'us.zoom.xos' }, windows: [] }, 'darwin')).toEqual([])
  })

  it('uses call pages alone when nothing is known about the microphone', () => {
    const calls = activeCalls({ holders: null, windows: [{ title: 'Zoom Meeting - Google Chrome' }] }, 'linux')
    expect(calls.map((call) => call.key)).toEqual(['web:zoom:chrome'])
  })

  it("marks a call app showing its call-ended screen", () => {
    const calls = activeCalls({ holders: [{ name: 'zoom' }], windows: [{ title: 'Meeting ended', name: 'zoom' }] }, 'linux')
    expect(calls[0]?.ended).toBe(true)
  })
})

describe('calls out of sight', () => {
  const chrome = [{ name: 'chrome', pid: 4121 }]
  const meetTab = { title: 'Meet – abc-defg-hij - Google Chrome', name: 'chrome' }
  const inbox = { title: 'Inbox (3) - Gmail - Google Chrome', name: 'chrome' }

  it('keeps a browser call while the browser holds the microphone, after switching tabs', () => {
    const before = activeCalls({ holders: chrome, windows: [meetTab] }, 'linux')
    expect(before.map((call) => call.key)).toEqual(['web:meet:abc-defg-hij'])
    const after = activeCalls({ holders: chrome, windows: [inbox] }, 'linux', before)
    expect(after).toEqual(before)
    // Still kept on the look after that.
    expect(activeCalls({ holders: chrome, windows: [] }, 'linux', after)).toEqual(before)
  })

  it('ends it when the browser lets go of the microphone', () => {
    const before = activeCalls({ holders: chrome, windows: [meetTab] }, 'linux')
    expect(activeCalls({ holders: [], windows: [] }, 'linux', before)).toEqual([])
    expect(activeCalls({ holders: [{ name: 'firefox' }], windows: [] }, 'linux', before)).toEqual([])
  })

  it('ends it when the same browser shows another call, and marks the call-ended page', () => {
    const before = activeCalls({ holders: chrome, windows: [meetTab] }, 'linux')
    const next = activeCalls({ holders: chrome, windows: [{ title: 'Meet – xyz-abcd-efg - Google Chrome', name: 'chrome' }] }, 'linux', before)
    expect(next.map((call) => call.key)).toEqual(['web:meet:xyz-abcd-efg'])
    const ended = activeCalls(
      { holders: chrome, windows: [{ title: 'Meet – abc-defg-hij – You left the meeting - Google Chrome', name: 'chrome' }] },
      'linux',
      before,
    )
    expect(ended.map((call) => [call.key, call.ended])).toEqual([['web:meet:abc-defg-hij', true]])
  })

  it('keeps the call app found in front while the microphone stays busy, whatever comes to the front', () => {
    const before = activeCalls({ holders: null, micInUse: true, frontmost: { bundleId: 'us.zoom.xos' }, windows: [] }, 'darwin')
    expect(before.map((call) => call.key)).toEqual(['app:zoom'])
    // Tabbed over to Slack: still the Zoom call, and Slack is not a second one.
    const away = activeCalls({ holders: null, micInUse: true, frontmost: { bundleId: 'com.tinyspeck.slackmacgap' }, windows: [] }, 'darwin', before)
    expect(away.map((call) => call.key)).toEqual(['app:zoom'])
    // Unknown while the app records too: kept.
    expect(activeCalls({ holders: null, micInUse: null, ownRecording: true, windows: [] }, 'darwin', away).map((call) => call.key)).toEqual(['app:zoom'])
    // The microphone is free: over.
    expect(activeCalls({ holders: null, micInUse: false, frontmost: { bundleId: 'us.zoom.xos' }, windows: [] }, 'darwin', away)).toEqual([])
  })

  it('does not take the app in front for a call while the app itself records', () => {
    expect(activeCalls({ holders: null, micInUse: null, ownRecording: true, frontmost: { bundleId: 'com.tinyspeck.slackmacgap' }, windows: [] }, 'darwin')).toEqual([])
  })
})

describe('calendar matching', () => {
  const MINUTE = 60_000
  const NOW = Date.UTC(2026, 11, 2, 15)
  const event = (id: string, startMin: number, lengthMin: number, meetingUrl: string | null): CalendarEvent => ({
    id,
    title: id,
    startAt: NOW + startMin * MINUTE,
    endAt: NOW + (startMin + lengthMin) * MINUTE,
    allDay: false,
    location: null,
    meetingUrl,
    attendees: [],
  })

  it('matches the meeting code, whatever the time', () => {
    const events = [event('later', 120, 30, 'https://meet.google.com/abc-defg-hij'), event('now', -5, 30, 'https://meet.google.com/zzz-zzzz-zzz')]
    expect(matchCallToEvent({ service: 'meet', code: 'abc-defg-hij' }, events, NOW)?.id).toBe('later')
  })

  it('matches Zoom ids however they are written', () => {
    const events = [event('sync', 60, 30, 'https://acme.zoom.us/j/81234567890?pwd=1')]
    expect(matchCallToEvent({ service: 'zoom', code: '81234567890' }, events, NOW)?.id).toBe('sync')
  })

  it('otherwise takes the event on now, preferring the same service', () => {
    const events = [
      event('teams', -2, 30, 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0'),
      event('zoom', 0, 30, 'https://zoom.us/j/81234567890'),
      event('lunch', -10, 60, null),
    ]
    expect(matchCallToEvent({ service: 'teams', code: null }, events, NOW)?.id).toBe('teams')
    expect(matchCallToEvent({ service: null, code: null }, events, NOW)?.id).toBe('zoom')
    expect(matchCallToEvent({ service: null, code: null }, [events[2]!], NOW)?.id).toBe('lunch')
  })

  it('does not match an event whose link is another meeting on the same service', () => {
    const events = [event('other', 0, 30, 'https://meet.google.com/zzz-zzzz-zzz')]
    expect(matchCallToEvent({ service: 'meet', code: 'abc-defg-hij' }, events, NOW)).toBeNull()
  })

  it('matches nothing when no event is on', () => {
    expect(matchCallToEvent({ service: null, code: null }, [event('tomorrow', 24 * 60, 30, null)], NOW)).toBeNull()
  })
})

describe('sign-off phrases', () => {
  it.each([
    'Okay, thanks everyone, bye!',
    'Alright, talk soon.',
    'See you next week',
    'Perfect, have a great weekend',
    'Gut, dann bis bald. Tschüss!',
    'Merci à tous, au revoir',
    'Vale, hasta luego',
    'Va bene, grazie a tutti. Ciao ciao',
    'Beleza, tchau',
    'Oké, tot ziens',
  ])('hears a sign-off in %s', (text) => {
    expect(endsWithSignOff(text)).toBe(true)
  })

  it.each([
    'Thanks everyone for joining today, let us start with the roadmap and then pricing.',
    'We should say goodbye to the old pricing page sometime and move everything to the new one',
    'The byelaws need a review',
    '',
  ])('hears none in %s', (text) => {
    expect(endsWithSignOff(text)).toBe(false)
  })
})

describe('end-of-call vote', () => {
  it('sends the end of the transcript and asks for one word', () => {
    const prompt = buildEndVotePrompt([
      { speaker: 'Others', text: 'Okay, thanks, bye' },
      { speaker: 'Me', text: 'Bye!' },
    ])
    expect(prompt.system).toContain('ENDED or ONGOING')
    expect(prompt.user).toContain('Others: Okay, thanks, bye\nMe: Bye!')
  })

  it('keeps only the last part of a long transcript', () => {
    const prompt = buildEndVotePrompt([{ speaker: 'Me', text: 'x'.repeat(5000) }, { speaker: 'Me', text: 'the end' }])
    expect(prompt.user.length).toBeLessThan(2700)
    expect(prompt.user).toContain('the end')
  })

  it('reads only a clear ENDED as yes', () => {
    expect(parseEndVote('ENDED')).toBe(true)
    expect(parseEndVote(' ended.\n')).toBe(true)
    expect(parseEndVote('ONGOING')).toBe(false)
    expect(parseEndVote('ENDED? Maybe ONGOING')).toBe(false)
    expect(parseEndVote('I cannot tell')).toBe(false)
  })
})
