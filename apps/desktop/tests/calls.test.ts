import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings, mergeSettings } from '@undertone/core/defaults'
import type { CallObservation, CallOffer, EndCountdown } from '@undertone/core/calls'
import type { DeepPartial, MeetingState, Settings } from '@undertone/core/types'
import { parseCallWindows, parseMicReport } from '../src/main/input/macHelper'
import {
  parseConsentStore,
  parsePactlJson,
  parsePactlText,
  parseWindowsTitles,
  parseWmctrl,
  parseXdotoolNames,
} from '../src/main/calls/parsers'
import {
  CallProbe,
  ConsentStoreMicMonitor,
  HelperMicMonitor,
  PactlMicMonitor,
  PowerShellSession,
  PowerShellWindowLister,
  SHELL_ANSWER_LIMIT_MS,
  SHELL_BACKOFF_MS,
  SHELL_STARTUP_LIMIT_MS,
  SHELL_WAIT_MS,
  X11WindowLister,
  isOwn,
  ownNames,
  type MacCallSource,
  type OwnProcess,
  type RunTool,
  type ShellChild,
} from '../src/main/calls/system'
import { CallService, POLL_WATCHDOG_MS } from '../src/main/calls/service'

const fixture = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', 'calls', name), 'utf8')

const own: OwnProcess = {
  pids: () => new Set([100, 101, 3162292]),
  names: ownNames('Vocalis', 'C:\\Users\\sam\\AppData\\Local\\Programs\\Vocalis\\Vocalis.exe'),
  executable: 'C:\\Users\\sam\\AppData\\Local\\Programs\\Vocalis\\Vocalis.exe',
}

describe('pactl', () => {
  it('reads the JSON list of recording programs', () => {
    expect(parsePactlJson(fixture('pactl-source-outputs.json'))).toEqual([
      { name: 'zoom', displayName: 'Zoom', pid: 3162290 },
      { name: 'chrome', displayName: 'Google Chrome', pid: 3162291 },
      { name: 'vocalis', displayName: 'Vocalis', pid: 3162292 },
    ])
  })

  it('reads the plain-text list the same way', () => {
    expect(parsePactlText(fixture('pactl-source-outputs.txt'))).toEqual(parsePactlJson(fixture('pactl-source-outputs.json')))
  })

  it('reads a translated plain-text list from PipeWire', () => {
    expect(parsePactlText(fixture('pactl-source-outputs.de.txt'))).toEqual([
      { name: 'teams-for-linux', displayName: 'Microsoft Teams', pid: 48211 },
      { name: 'firefox', displayName: 'Firefox', pid: 3310 },
    ])
  })

  it('rejects output that is not the list', () => {
    expect(parsePactlJson('Connection failure: Connection refused')).toBeNull()
    expect(parsePactlJson('{"error":true}')).toBeNull()
    expect(parsePactlJson('[]')).toEqual([])
  })

  it('leaves out the app itself, and falls back to plain text', async () => {
    const calls: string[][] = []
    const run: RunTool = async (command, args) => {
      calls.push([command, ...args])
      return args.includes('json') ? null : fixture('pactl-source-outputs.txt')
    }
    const monitor = new PactlMicMonitor(run, own, () => null)
    const report = await monitor.holders()
    expect(report.holders?.map((holder) => holder.name)).toEqual(['zoom', 'chrome'])
    expect(report.micInUse).toBe(true)
    await monitor.holders()
    // Having seen JSON fail, it goes straight to plain text.
    expect(calls.map((call) => call.join(' '))).toEqual([
      'pactl -f json list source-outputs',
      'pactl list source-outputs',
      'pactl list source-outputs',
    ])
  })

  it('leaves out recorders the app started, and keeps Signal running under the system electron', async () => {
    const parents: Record<number, number> = { 7001: 7000, 7000: 101, 8001: 1 }
    const holders = JSON.stringify([
      { properties: { 'application.process.binary': 'parec', 'application.name': 'parec', 'application.process.id': '7001' } },
      { properties: { 'application.process.binary': 'electron', 'application.name': 'Signal', 'application.process.id': '8001' } },
    ])
    const linuxOwn: OwnProcess = { pids: () => new Set([100, 101]), names: ownNames('Vocalis', '/usr/lib/electron/electron'), executable: '/usr/lib/electron/electron' }
    const monitor = new PactlMicMonitor(async () => holders, linuxOwn, (pid) => parents[pid] ?? null)
    const report = await monitor.holders()
    expect(report.holders?.map((holder) => holder.displayName)).toEqual(['Signal'])
  })

  it('reports "unknown" without pactl', async () => {
    const monitor = new PactlMicMonitor(async () => null, own, () => null)
    expect(await monitor.holders()).toEqual({ holders: null, micInUse: null })
  })
})

describe('Windows microphone record', () => {
  it('lists programs using the microphone now', () => {
    expect(parseConsentStore(fixture('consent-store.txt'))).toEqual([
      { path: 'MSTeams_8wekyb3d8bbwe', name: 'MSTeams_8wekyb3d8bbwe', pid: null },
      { path: 'C:#Program Files#Google#Chrome#Application#chrome.exe', name: 'chrome.exe', pid: null },
      { path: 'C:#Users#sam#AppData#Local#Programs#Vocalis#Vocalis.exe', name: 'Vocalis.exe', pid: null },
    ])
  })

  it('leaves out the app itself', async () => {
    const run: RunTool = async (command, args) => {
      expect(command).toBe('reg')
      expect(args).toEqual(['query', expect.stringMatching(/ConsentStore\\microphone$/), '/s'])
      return fixture('consent-store.txt')
    }
    const report = await new ConsentStoreMicMonitor(run, own).holders()
    expect(report.holders?.map((holder) => holder.name)).toEqual(['MSTeams_8wekyb3d8bbwe', 'chrome.exe'])
  })

  it('drops a desktop program left "in use" that is no longer running', async () => {
    const run: RunTool = async () => fixture('consent-store.txt')
    const running = vi.fn(async () => new Set(['explorer', 'notepad']))
    const report = await new ConsentStoreMicMonitor(run, own, running).holders()
    // Chrome is gone; the Store app cannot be checked by program, so it stays.
    expect(report.holders?.map((holder) => holder.name)).toEqual(['MSTeams_8wekyb3d8bbwe'])
    expect(report.micInUse).toBe(true)
    // Not knowing what runs keeps them all.
    const unknown = await new ConsentStoreMicMonitor(run, own, async () => null).holders()
    expect(unknown.holders).toHaveLength(2)
  })
})

/** A PowerShell stand-in: answers each command after `delayMs`, or never. */
class FakeShell extends EventEmitter implements ShellChild {
  stdout = new EventEmitter()
  killed: NodeJS.Signals[] = []
  written: string[] = []
  constructor(private readonly reply: (command: string) => string | null, private readonly delayMs: () => number = () => 0) {
    super()
  }
  stdin = {
    write: (text: string): boolean => {
      this.written.push(text)
      const marker = /; '(<<vocalis-\d+>>)'\n$/.exec(text)?.[1]
      if (!marker) return true
      const answer = this.reply(text)
      if (answer !== null) setTimeout(() => this.stdout.emit('data', Buffer.from(`${answer}\r\n${marker}\r\n`)), this.delayMs())
      return true
    },
  }
  kill(signal?: NodeJS.Signals): boolean {
    this.killed.push(signal ?? 'SIGTERM')
    setTimeout(() => this.emit('exit'), 0)
    return true
  }
}

describe('PowerShell, kept running', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const titles = '4121\tchrome\tMeet – abc-defg-hij - Google Chrome'

  it('starts once and answers every look from the same shell', async () => {
    const shells: FakeShell[] = []
    const session = new PowerShellSession(() => {
      const shell = new FakeShell(() => titles)
      shells.push(shell)
      return shell
    })
    const lister = new PowerShellWindowLister(session)
    expect(await lister.windows()).toEqual([{ title: 'Meet – abc-defg-hij - Google Chrome', name: 'chrome.exe', pid: 4121 }])
    expect(await lister.windows()).toHaveLength(1)
    expect(shells).toHaveLength(1)
    session.close()
  })

  it('gives a cold start time, without holding up the look', async () => {
    vi.useFakeTimers()
    const shells: FakeShell[] = []
    let delay = 8000
    const session = new PowerShellSession(() => {
      const shell = new FakeShell(() => titles, () => delay)
      shells.push(shell)
      return shell
    })
    const first = session.run('Get-Process')
    await vi.advanceTimersByTimeAsync(SHELL_WAIT_MS)
    expect(await first).toBeNull() // the look moved on
    expect(await session.run('Get-Process')).toBeNull() // busy, not a second shell
    await vi.advanceTimersByTimeAsync(8000)
    expect(shells[0]!.killed).toEqual([]) // still starting: not killed
    delay = 100
    const warm = session.run('Get-Process')
    await vi.advanceTimersByTimeAsync(100)
    expect(await warm).toContain('chrome')
    expect(shells).toHaveLength(1)
    session.close()
  })

  it('kills a shell that hangs, and waits a growing pause before the next', async () => {
    vi.useFakeTimers()
    const shells: FakeShell[] = []
    let hang = true
    const session = new PowerShellSession(() => {
      const shell = new FakeShell(() => (hang ? null : titles))
      shells.push(shell)
      return shell
    })
    const lister = new PowerShellWindowLister(session)
    const look = lister.windows()
    await vi.advanceTimersByTimeAsync(SHELL_WAIT_MS)
    expect(await look).toEqual([])
    await vi.advanceTimersByTimeAsync(SHELL_STARTUP_LIMIT_MS)
    expect(shells[0]!.killed).toEqual(['SIGKILL'])
    // Backing off: looks get nothing, and no shell is started.
    for (let i = 0; i < 5; i++) {
      expect(await lister.windows()).toEqual([])
      await vi.advanceTimersByTimeAsync(3000)
    }
    expect(shells).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(SHELL_BACKOFF_MS)
    // The second shell hangs too: killed, and the pause doubles.
    void lister.windows()
    await vi.advanceTimersByTimeAsync(SHELL_STARTUP_LIMIT_MS)
    expect(shells).toHaveLength(2)
    expect(shells[1]!.killed).toEqual(['SIGKILL'])
    await vi.advanceTimersByTimeAsync(SHELL_BACKOFF_MS)
    expect(await lister.windows()).toEqual([])
    expect(shells).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(SHELL_BACKOFF_MS)
    hang = false
    const answered = lister.windows()
    await vi.advanceTimersByTimeAsync(0)
    expect(await answered).toHaveLength(1)
    expect(shells).toHaveLength(3)
    // A warm shell that stops answering is given less time.
    hang = true
    void lister.windows()
    await vi.advanceTimersByTimeAsync(SHELL_ANSWER_LIMIT_MS)
    expect(shells[2]!.killed).toEqual(['SIGKILL'])
    session.close()
  })

  it('backs off when PowerShell is missing', async () => {
    vi.useFakeTimers()
    let spawns = 0
    const session = new PowerShellSession(() => {
      spawns++
      throw new Error('ENOENT')
    })
    expect(await session.run('x')).toBeNull()
    expect(await session.run('x')).toBeNull()
    expect(spawns).toBe(1)
  })
})

describe('window titles', () => {
  it('reads wmctrl', () => {
    expect(parseWmctrl(fixture('wmctrl.txt'))).toEqual([
      { title: 'Meet – abc-defg-hij - Google Chrome', pid: 4121 },
      { title: 'Terminal', pid: 5530 },
      { title: 'Desktop', pid: 1205 },
      { title: 'Zoom Meeting', pid: 6012 },
    ])
  })

  it('reads xdotool', () => {
    expect(parseXdotoolNames(fixture('xdotool.txt'))).toEqual([
      { title: 'Meet – abc-defg-hij - Google Chrome' },
      { title: 'Terminal' },
      { title: 'Inbox - Mozilla Thunderbird' },
    ])
  })

  it('reads the PowerShell query', () => {
    expect(parseWindowsTitles(fixture('windows-titles.txt'))).toEqual([
      { title: 'Meeting with Sam Lee | Microsoft Teams - Google Chrome', name: 'chrome.exe', pid: 4121 },
      { title: 'Zoom Meeting', name: 'Zoom.exe', pid: 6012 },
      { title: 'notes.txt - Notepad', name: 'notepad.exe', pid: 9001 },
    ])
  })

  it('uses wmctrl with process names, else xdotool', async () => {
    const names: Record<number, string> = { 4121: 'chrome', 6012: 'zoom' }
    const withWmctrl = new X11WindowLister(async (command) => (command === 'wmctrl' ? fixture('wmctrl.txt') : null), async (pid) => names[pid] ?? null)
    expect((await withWmctrl.windows())[0]).toEqual({ title: 'Meet – abc-defg-hij - Google Chrome', pid: 4121, name: 'chrome' })
    const withXdotool = new X11WindowLister(async (command, args) => {
      if (command === 'xdotool') {
        expect(args).toEqual(['search', '--onlyvisible', '--name', '.', 'getwindowname', '%@'])
        return fixture('xdotool.txt')
      }
      return null
    })
    expect(await withXdotool.windows()).toHaveLength(3)
    expect(await new X11WindowLister(async () => null).windows()).toEqual([])
  })
})

describe('recognising the app itself', () => {
  it('by process, name or executable path', () => {
    expect(isOwn({ name: 'zoom', pid: 100 }, own)).toBe(true)
    expect(isOwn({ name: 'Vocalis' }, own)).toBe(true)
    // Other apps run under the system `electron` too; and a program with a process id is told by that alone.
    expect(isOwn({ name: 'electron' }, own)).toBe(false)
    expect(ownNames('Vocalis', '/usr/lib/electron/electron')).toEqual(['vocalis'])
    expect(isOwn({ name: 'vocalis', pid: 4000 }, own)).toBe(false)
    expect(isOwn({ name: 'parec', pid: 4001 }, own, own.pids(), (pid) => (pid === 4001 ? 101 : null))).toBe(true)
    expect(isOwn({ path: 'C:#Users#sam#AppData#Local#Programs#Vocalis#Vocalis.exe' }, own)).toBe(true)
    expect(isOwn({ name: 'zoom', pid: 4000 }, own)).toBe(false)
  })
})

describe('the macOS helper answers', () => {
  it('reads microphone holders', () => {
    expect(
      parseMicReport({ processes: [{ pid: 812, bundleId: 'us.zoom.xos', name: 'zoom.us' }, { pid: 'x' }], inUse: true, frontmost: { pid: 9, bundleId: 'com.apple.finder', name: 'Finder' } }),
    ).toEqual({
      holders: [{ pid: 812, bundleId: 'us.zoom.xos', name: 'zoom.us' }],
      micInUse: true,
      frontmost: { pid: 9, bundleId: 'com.apple.finder', name: 'Finder' },
    })
  })

  it('reads the older systems’ answer, which has no holders', () => {
    expect(parseMicReport({ processes: null, inUse: true, frontmost: { bundleId: 'us.zoom.xos', name: 'zoom.us', pid: 812 } })).toMatchObject({
      holders: null,
      micInUse: true,
    })
    expect(parseMicReport(null)).toBeNull()
  })

  it('reads call windows, and drops malformed ones', () => {
    expect(
      parseCallWindows({
        windows: [
          { pid: 640, bundleId: 'com.google.Chrome', name: 'Google Chrome', title: 'Meet – abc-defg-hij', url: 'meet.google.com/abc-defg-hij' },
          { pid: 641, title: 'no owner' },
          'junk',
        ],
      }),
    ).toEqual([{ pid: 640, bundleId: 'com.google.Chrome', name: 'Google Chrome', title: 'Meet – abc-defg-hij', url: 'meet.google.com/abc-defg-hij' }])
    expect(parseCallWindows({})).toBeNull()
  })
})

describe('looking at the system', () => {
  const lister = (windows: { title: string; name?: string; pid?: number }[]) => {
    const spy = vi.fn(async () => windows)
    return { windows: spy, spy }
  }

  it('reads titles only when a browser has the microphone', async () => {
    const titles = lister([{ title: 'Meet – abc-defg-hij - Google Chrome', name: 'chrome', pid: 4121 }, { title: 'Vocalis', pid: 101 }])
    const zoomOnly = new CallProbe('win32', { holders: async () => ({ holders: [{ name: 'Zoom.exe' }], micInUse: true }) }, titles, own)
    expect((await zoomOnly.observe()).windows).toEqual([])
    expect(titles.spy).not.toHaveBeenCalled()

    const chrome = new CallProbe('linux', { holders: async () => ({ holders: [{ name: 'chrome', pid: 4121 }], micInUse: true }) }, titles, own)
    const observation = await chrome.observe()
    // The app's own windows are left out.
    expect(observation.windows).toEqual([{ title: 'Meet – abc-defg-hij - Google Chrome', name: 'chrome', pid: 4121 }])
  })

  it('reads no titles for a program that is not a call app or browser (Linux)', async () => {
    const titles = lister([{ title: 'Meet – abc-defg-hij - Google Chrome' }])
    const recorder = new CallProbe('linux', { holders: async () => ({ holders: [{ name: 'audacity', pid: 50 }], micInUse: true }) }, titles, own)
    expect((await recorder.observe()).windows).toEqual([])
    // A call app on Linux: its windows are not read either (its call-ended screen is read only on macOS).
    const zoom = new CallProbe('linux', { holders: async () => ({ holders: [{ name: 'zoom', pid: 51 }], micInUse: true }) }, titles, own)
    expect((await zoom.observe()).windows).toEqual([])
    expect(titles.spy).not.toHaveBeenCalled()
  })

  it('reads no titles, and assumes no browser, when the holders are unknown (Windows, Linux)', async () => {
    const titles = lister([{ title: 'Meet – abc-defg-hij - Google Chrome' }])
    for (const platform of ['win32', 'linux'] as const) {
      const unknown = new CallProbe(platform, { holders: async () => ({ holders: null, micInUse: null }) }, titles, own)
      expect((await unknown.observe()).windows).toEqual([])
    }
    expect(titles.spy).not.toHaveBeenCalled()
  })

  it('does not take its own recording for the microphone in use (macOS)', async () => {
    const report = { holders: [{ pid: 101, bundleId: 'io.vocalis.app', name: 'Vocalis' }], micInUse: true, frontmost: { bundleId: 'com.tinyspeck.slackmacgap' } }
    const helper: MacCallSource = { micHolders: async () => report, callWindows: vi.fn(async () => []) }
    const monitor = new HelperMicMonitor(() => helper, own)
    expect(await monitor.holders()).toMatchObject({ holders: [], micInUse: false })
    const probe = new CallProbe('darwin', monitor, monitor, own)
    expect(await probe.observe()).toMatchObject({ holders: [], micInUse: false, windows: [] })
    expect(helper.callWindows).not.toHaveBeenCalled()
  })

  it('treats "in use" as unknown on older macOS while recording itself', async () => {
    const titles = lister([])
    let recording = true
    const recordingOwn: OwnProcess = { ...own, recording: () => recording }
    const mic = { holders: async () => ({ holders: null, micInUse: true, frontmost: { bundleId: 'com.tinyspeck.slackmacgap' } }) }
    const probe = new CallProbe('darwin', mic, titles, recordingOwn)
    const observation = await probe.observe()
    expect(observation).toMatchObject({ holders: null, micInUse: null, ownRecording: true })
    expect(titles.spy).not.toHaveBeenCalled()
    // A call being followed still has its windows read.
    await probe.observe({ callsKnown: true })
    expect(titles.spy).toHaveBeenCalledTimes(1)
    recording = false
    expect(await probe.observe()).toMatchObject({ micInUse: true })
  })

  it('reuses the last window list while the helper is busy', async () => {
    let now = 0
    let answer: { title: string; name: string }[] | null = [{ title: 'Meet – abc-defg-hij', name: 'Google Chrome' }]
    const helper: MacCallSource = { micHolders: async () => null, callWindows: async () => answer }
    const monitor = new HelperMicMonitor(() => helper, own, () => now)
    expect(await monitor.windows()).toHaveLength(1)
    answer = null
    now = 3000
    expect(await monitor.windows()).toHaveLength(1)
    now = 20_000
    expect(await monitor.windows()).toEqual([])
  })

  it('reads nothing at all while nobody uses the microphone', async () => {
    const titles = lister([])
    const quiet = new CallProbe('linux', { holders: async () => ({ holders: [], micInUse: false }) }, titles, own)
    expect(await quiet.observe()).toEqual({ holders: [], micInUse: false, frontmost: null, windows: [] })
    expect(titles.spy).not.toHaveBeenCalled()
  })
})

describe('call service', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function setup(observation: () => CallObservation, patch: DeepPartial<Settings> = {}) {
    let current = mergeSettings(defaultSettings('linux'), patch)
    let state: MeetingState = { status: 'idle', meetingId: null, startedAt: null, systemAudio: false, message: null }
    const offers: (CallOffer | null)[] = []
    const countdowns: (EndCountdown | null)[] = []
    const started: { calendarEventId?: string }[] = []
    let stops = 0
    const service: CallService = new CallService({
      platform: 'linux',
      probe: { observe: async () => observation() },
      settings: () => current,
      updateSettings: (next) => {
        current = mergeSettings(current, next)
      },
      calendarEvents: () => [
        {
          id: 'e1',
          title: 'Design review',
          startAt: Date.now() - 60_000,
          endAt: Date.now() + 30 * 60_000,
          allDay: false,
          location: null,
          meetingUrl: 'https://zoom.us/j/81234567890',
          attendees: [],
        },
      ],
      startingSoon: () => [],
      meetingState: () => state,
      startMeeting: async (options) => {
        started.push(options)
        state = { status: 'recording', meetingId: 'm1', startedAt: Date.now(), systemAudio: true, message: null }
        service.meetingStateChanged(state)
      },
      stopMeeting: async () => {
        stops++
        state = { status: 'idle', meetingId: null, startedAt: null, systemAudio: false, message: null }
        service.meetingStateChanged(state)
      },
      hasRecordedMeeting: () => false,
      languageModel: () => null,
      transcript: () => [],
      showOffer: (offer) => offers.push(offer),
      showCountdown: (countdown) => countdowns.push(countdown),
      announceSwitchedOff: () => {},
    })
    return {
      service,
      offers,
      countdowns,
      started,
      stops: () => stops,
      settings: () => current,
      update: (next: DeepPartial<Settings>) => {
        current = mergeSettings(current, next)
      },
    }
  }

  it('keeps notes for a call in the browser running while the user switches tabs', async () => {
    vi.useFakeTimers()
    let holders = [{ name: 'chrome', pid: 4121 }]
    let windows = [{ title: 'Meet – abc-defg-hij - Google Chrome', name: 'chrome', pid: 4121 }]
    const run = setup(() => ({ holders, micInUse: holders.length > 0, windows }))
    await run.service.poll()
    run.service.respond(run.offers.at(-1)!.id, 'take')
    await vi.advanceTimersByTimeAsync(0)
    windows = [{ title: 'Inbox (3) - Gmail - Google Chrome', name: 'chrome', pid: 4121 }]
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(3000)
      await run.service.poll()
    }
    expect(run.countdowns).toEqual([])
    // Leaving the call lets go of the microphone.
    holders = []
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(3000)
      await run.service.poll()
    }
    expect(run.countdowns.at(-1)).toMatchObject({ reason: 'tabClosed' })
    run.service.stop()
  })

  it('unlinks the call and ends nothing once detection is switched off', async () => {
    vi.useFakeTimers()
    let holders = [{ name: 'zoom', pid: 4000 }]
    const run = setup(() => ({ holders, micInUse: holders.length > 0, windows: [] }))
    run.service.start()
    await vi.advanceTimersByTimeAsync(0)
    run.service.respond(run.offers.at(-1)!.id, 'take')
    await vi.advanceTimersByTimeAsync(0)
    run.update({ calls: { detect: false } })
    run.service.apply()
    holders = []
    run.service.segment('thanks everyone, bye')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    run.service.segment('bye')
    expect(run.countdowns).toEqual([])
    expect(run.stops()).toBe(0)
    expect(run.service.detector.phase).toBe('recording')
    run.service.stop()
  })

  it('gives up on a look that hangs, and looks again', async () => {
    vi.useFakeTimers()
    let looks = 0
    const run = setup(() => ({ holders: [{ name: 'zoom' }], windows: [] }))
    ;(run.service as unknown as { deps: { probe: { observe: () => Promise<CallObservation> } } }).deps.probe = {
      observe: () => {
        looks++
        return looks === 1 ? new Promise(() => {}) : Promise.resolve({ holders: [{ name: 'zoom' }], windows: [] })
      },
    }
    void run.service.poll()
    await vi.advanceTimersByTimeAsync(3000)
    await run.service.poll()
    expect(looks).toBe(1) // still within the limit: waits for it
    await vi.advanceTimersByTimeAsync(POLL_WATCHDOG_MS)
    await run.service.poll()
    expect(looks).toBe(2)
    expect(run.offers.at(-1)).toMatchObject({ kind: 'call', call: { label: 'Zoom' } })
    run.service.stop()
  })

  it('offers a call seen through pactl, with its calendar event, and starts notes for it', async () => {
    const run = setup(() => ({ holders: parsePactlJson(fixture('pactl-source-outputs.json'))!.slice(0, 1), micInUse: true, windows: [] }))
    await run.service.poll()
    const offer = run.offers.at(-1)!
    expect(offer).toMatchObject({ kind: 'call', call: { label: 'Zoom' }, event: { id: 'e1', title: 'Design review' } })
    run.service.respond(offer.id, 'take')
    await Promise.resolve()
    expect(run.started).toEqual([{ calendarEventId: 'e1' }])
    expect(run.settings().calls.acceptedOffers).toBe(1)
    run.service.stop()
  })

  it('looks at nothing while detection is off', async () => {
    const observe = vi.fn((): CallObservation => ({ holders: [{ name: 'zoom' }], windows: [] }))
    const run = setup(observe, { calls: { detect: false } })
    run.service.start()
    await run.service.poll()
    expect(run.offers).toEqual([])
    run.service.stop()
  })

  it('counts down and stops when the call app lets go of the microphone', async () => {
    vi.useFakeTimers()
    let holders = [{ name: 'zoom', pid: 4000 }]
    const run = setup(() => ({ holders, micInUse: holders.length > 0, windows: [] }))
    await run.service.poll()
    run.service.respond(run.offers.at(-1)!.id, 'take')
    await vi.advanceTimersByTimeAsync(0)
    run.service.othersAudio(new Int16Array([0, 12_000, 0, 0]))
    holders = []
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(3000)
      await run.service.poll()
    }
    expect(run.countdowns.at(-1)).toMatchObject({ reason: 'micReleased', paused: false })
    run.service.hover(true)
    expect(run.countdowns.at(-1)?.paused).toBe(true)
    run.service.hover(false)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(run.stops()).toBe(1)
    run.service.stop()
  })

  it('switches itself off and says so after 35 ignored cards', async () => {
    vi.useFakeTimers()
    const announce = vi.fn()
    const run = setup(() => ({ holders: [{ name: 'slack' }], windows: [] }), { calls: { ignoredOffers: 34 } })
    // Replace the announcement to see it.
    ;(run.service as unknown as { deps: { announceSwitchedOff: () => void } }).deps.announceSwitchedOff = announce
    await run.service.poll()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(run.settings().calls).toMatchObject({ detect: false, switchedOff: true, ignoredOffers: 35 })
    expect(announce).toHaveBeenCalledTimes(1)
    run.service.stop()
  })
})
