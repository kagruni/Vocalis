import { beforeEach, describe, expect, it } from 'vitest'
import {
  CallDetector,
  COUNTDOWN_MS,
  IGNORED_OFFER_LIMIT,
  LINK_AFTER_MS,
  MAX_HOVER_PAUSE_MS,
  OFFER_MS,
  RELEASE_GRACE_MS,
  SILENCE_MS,
  VOTE_INTERVAL_MS,
  type ActiveCall,
  type CallDetectorHost,
  type CallDetectorSettings,
  type CallDetectorStats,
  type CallOffer,
  type EndCountdown,
  type StartRequest,
} from '../src/calls'

/** A clock whose time only moves when the test says so. */
class FakeClock {
  time = 1_000_000
  private timers: { at: number; callback: () => void; id: number }[] = []
  private nextId = 1

  now = (): number => this.time
  setTimeout = (callback: () => void, ms: number): unknown => {
    const id = this.nextId++
    this.timers.push({ at: this.time + ms, callback, id })
    return id
  }
  clearTimeout = (handle: unknown): void => {
    this.timers = this.timers.filter((timer) => timer.id !== handle)
  }

  advance(ms: number): void {
    const end = this.time + ms
    for (;;) {
      const due = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      this.timers = this.timers.filter((timer) => timer !== due)
      this.time = due.at
      due.callback()
    }
    this.time = end
  }
}

/** Plays the host: records what the detector asked for, and acts like the meeting recorder. */
class FakeHost implements CallDetectorHost {
  clock = new FakeClock()
  current: CallDetectorSettings = { detect: true, autoStart: false, smartStop: false, ignoredApps: [] }
  counts: CallDetectorStats = { ignoredOffers: 0, acceptedOffers: 0, autoStartOffered: false }
  recorded = false
  offers: (CallOffer | null)[] = []
  countdowns: (EndCountdown | null)[] = []
  starts: StartRequest[] = []
  stops = 0
  switchedOff = 0
  events: Record<string, { id: string; title: string }> = {}
  votes: boolean[] = []
  detector!: CallDetector
  vote?: () => Promise<boolean>

  settings = (): CallDetectorSettings => this.current
  stats = (): CallDetectorStats => this.counts
  saveStats = (patch: Partial<CallDetectorStats>): void => {
    this.counts = { ...this.counts, ...patch }
  }
  hasRecordedMeeting = (): boolean => this.recorded
  matchEvent = (call: ActiveCall) => this.events[call.key] ?? null
  showOffer = (offer: CallOffer | null): void => {
    this.offers.push(offer)
  }
  showCountdown = (countdown: EndCountdown | null): void => {
    this.countdowns.push(countdown)
  }
  // The recorder starts at once, records the other side, and reports back.
  startRecording = (request: StartRequest): void => {
    this.starts.push(request)
    this.recorded = true
    this.detector.recordingChanged(true, { othersCaptured: true })
  }
  stopRecording = (): void => {
    this.stops++
    this.detector.recordingChanged(false)
  }
  enableAutoStart = (): void => {
    this.current = { ...this.current, autoStart: true }
  }
  switchOff = (): void => {
    this.switchedOff++
    this.current = { ...this.current, detect: false }
  }

  get offer(): CallOffer | null {
    return this.offers.at(-1) ?? null
  }
  get countdown(): EndCountdown | null {
    return this.countdowns.at(-1) ?? null
  }
}

const zoom: ActiveCall = { key: 'app:zoom', appId: 'zoom', label: 'Zoom', source: 'app', service: null, code: null, ended: false }
const slack: ActiveCall = { key: 'app:slack', appId: 'slack', label: 'Slack', source: 'app', service: null, code: null, ended: false }
const meet: ActiveCall = {
  key: 'web:meet:abc-defg-hij',
  appId: 'chrome',
  label: 'Google Meet in Chrome',
  source: 'browser',
  service: 'meet',
  code: 'abc-defg-hij',
  ended: false,
}

let host: FakeHost
let detector: CallDetector

/** Lets `ms` pass, looking every 3 s and seeing `calls` each time, as the app does. */
function poll(calls: ActiveCall[], ms = 3000): void {
  for (let elapsed = 0; elapsed < ms; elapsed += 3000) {
    host.clock.advance(Math.min(3000, ms - elapsed))
    detector.observe(calls)
  }
}

/** Lets the model's answer arrive. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** Keeps the other side audible, so silence does not end the call. */
function talk(): void {
  detector.othersLevel(0.2)
}

beforeEach(() => {
  host = new FakeHost()
  detector = new CallDetector(host)
  host.detector = detector
})

describe('offering notes', () => {
  it('shows the card when a call starts, with its calendar event', () => {
    host.events['app:zoom'] = { id: 'e1', title: 'Weekly sync' }
    detector.observe([zoom])
    expect(detector.phase).toBe('offered')
    expect(host.offer).toMatchObject({ kind: 'call', call: { key: 'app:zoom', label: 'Zoom' }, event: { id: 'e1', title: 'Weekly sync' }, canAlways: true })
  })

  it('offers each call once', () => {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'decline')
    poll([zoom], 30_000)
    expect(host.offers.filter(Boolean)).toHaveLength(1)
  })

  it('offers the same app again for its next call', () => {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'decline')
    poll([], 9000)
    detector.observe([zoom])
    expect(host.offers.filter(Boolean)).toHaveLength(2)
  })

  it('closes the card after 20 seconds and counts it as ignored', () => {
    detector.observe([zoom])
    host.clock.advance(OFFER_MS)
    expect(host.offer).toBeNull()
    expect(host.counts.ignoredOffers).toBe(1)
    expect(detector.phase).toBe('idle')
  })

  it('closes the card without counting it when the call ends first', () => {
    detector.observe([zoom])
    poll([], 9000)
    expect(host.offer).toBeNull()
    expect(host.counts.ignoredOffers).toBe(0)
  })

  it('starts notes on "Take notes", for the call and its event', () => {
    host.events['app:zoom'] = { id: 'e1', title: 'Weekly sync' }
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    expect(host.starts).toEqual([{ call: zoom, eventId: 'e1' }])
    expect(detector.phase).toBe('recording')
    expect(host.counts.acceptedOffers).toBe(1)
  })

  it('switches auto-start on with "Always take notes", and then needs no card', () => {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'always')
    expect(host.current.autoStart).toBe(true)
    detector.recordingChanged(false)
    poll([], 9000)
    detector.observe([slack])
    expect(host.starts.map((start) => start.call?.key)).toEqual(['app:zoom', 'app:slack'])
    expect(host.offers.filter(Boolean)).toHaveLength(1)
  })

  it('never offers an ignored app or a web service on the ignore list', () => {
    host.current.ignoredApps = ['slack', 'web:meet']
    detector.observe([slack, meet])
    expect(host.offers).toEqual([])
    detector.observe([slack, meet, zoom])
    expect(host.offer?.call?.key).toBe('app:zoom')
  })

  it('offers nothing while detection is off', () => {
    host.current.detect = false
    detector.observe([zoom])
    expect(host.offers).toEqual([])
  })

  it('offers auto-start after the third accepted card, once', () => {
    for (let round = 0; round < 4; round++) {
      detector.observe([zoom])
      detector.respond(host.offer!.id, 'take')
      if (round === 2) {
        expect(host.offer).toMatchObject({ kind: 'autoStart' })
        detector.respond(host.offer!.id, 'notNow')
      }
      detector.recordingChanged(false)
      poll([], 9000)
    }
    expect(host.offers.filter((offer) => offer?.kind === 'autoStart')).toHaveLength(1)
    expect(host.counts.autoStartOffered).toBe(true)
    expect(host.current.autoStart).toBe(false)
  })

  it('turns auto-start on from the follow-up card', () => {
    host.counts.acceptedOffers = 2
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    detector.respond(host.offer!.id, 'enableAutoStart')
    expect(host.current.autoStart).toBe(true)
    expect(host.offer).toBeNull()
  })

  it('switches itself off after 35 ignored cards when nothing was ever recorded', () => {
    host.counts.ignoredOffers = IGNORED_OFFER_LIMIT - 1
    detector.observe([zoom])
    host.clock.advance(OFFER_MS)
    expect(host.switchedOff).toBe(1)
    poll([], 9000)
    detector.observe([zoom])
    expect(host.offers.filter(Boolean)).toHaveLength(1)
  })

  it('keeps going after 35 ignored cards for someone who has recorded a meeting', () => {
    host.counts.ignoredOffers = IGNORED_OFFER_LIMIT + 5
    host.recorded = true
    detector.observe([zoom])
    host.clock.advance(OFFER_MS)
    expect(host.switchedOff).toBe(0)
  })
})

describe('calendar offers', () => {
  it('offers a starting event in the same card, without "Always"', () => {
    detector.calendarStarting({ id: 'e1', title: 'Design review' })
    expect(host.offer).toMatchObject({ kind: 'calendar', event: { id: 'e1' }, canAlways: false, call: null })
    detector.respond(host.offer!.id, 'take')
    expect(host.starts).toEqual([{ call: null, eventId: 'e1' }])
  })

  it('does not offer the call again when its event was already offered', () => {
    host.events['app:zoom'] = { id: 'e1', title: 'Design review' }
    detector.calendarStarting({ id: 'e1', title: 'Design review' })
    detector.respond(host.offer!.id, 'decline')
    detector.observe([zoom])
    expect(host.offers.filter(Boolean)).toHaveLength(1)
  })

  it('turns a calendar card into a call card when the call starts', () => {
    host.events['app:zoom'] = { id: 'e1', title: 'Design review' }
    detector.calendarStarting({ id: 'e1', title: 'Design review' })
    detector.observe([zoom])
    expect(host.offer).toMatchObject({ kind: 'call', call: { key: 'app:zoom' }, event: { id: 'e1' } })
    expect(host.counts.ignoredOffers).toBe(0)
  })

  it('links a call of that event that starts after notes were started from the calendar', () => {
    host.events['app:zoom'] = { id: 'e1', title: 'Design review' }
    detector.calendarStarting({ id: 'e1', title: 'Design review' })
    detector.respond(host.offer!.id, 'take')
    detector.observe([zoom])
    expect(host.offer).toBeNull()
    talk()
    poll([], 9000)
    expect(detector.phase).toBe('ending')
    expect(host.countdown?.reason).toBe('micReleased')
  })

  it('links a call of that event already going on when notes start from the calendar', () => {
    host.events['app:zoom'] = { id: 'e1', title: 'Design review' }
    host.current.ignoredApps = ['zoom']
    detector.observe([zoom, slack]) // nothing offered for Zoom; Slack's card is answered "Not this call"
    detector.respond(host.offer!.id, 'decline')
    host.current.ignoredApps = []
    detector.calendarStarting({ id: 'e1', title: 'Design review' })
    detector.respond(host.offer!.id, 'take')
    expect(host.starts).toEqual([{ call: null, eventId: 'e1' }])
    talk()
    poll([slack], 9000)
    expect(host.countdown?.reason).toBe('micReleased')
  })

  it('takes another call only once it has lasted, for notes started from the calendar', () => {
    detector.calendarStarting({ id: 'e1', title: 'Design review' })
    detector.respond(host.offer!.id, 'take')
    talk()
    poll([zoom], 6000)
    poll([], 9000) // a short grab of the microphone
    expect(detector.phase).toBe('recording')
    poll([zoom], LINK_AFTER_MS + 3000)
    talk()
    poll([], 9000)
    expect(host.countdown?.reason).toBe('micReleased')
  })
})

describe('ending notes', () => {
  function recordZoom(): void {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
  }

  it('counts down when the call app lets go of the microphone for 8 seconds', () => {
    recordZoom()
    talk()
    poll([], 6000)
    expect(detector.phase).toBe('recording')
    poll([], 3000)
    expect(detector.phase).toBe('ending')
    expect(host.countdown).toMatchObject({ reason: 'micReleased', detail: 'Zoom let go of the microphone', remainingMs: COUNTDOWN_MS, paused: false })
    host.clock.advance(COUNTDOWN_MS)
    expect(host.stops).toBe(1)
    expect(detector.phase).toBe('idle')
    expect(host.countdown).toBeNull()
  })

  it('says the tab closed for a call in the browser', () => {
    detector.observe([meet])
    detector.respond(host.offer!.id, 'take')
    talk()
    poll([], 9000)
    expect(host.countdown?.reason).toBe('tabClosed')
  })

  it('does not end when the microphone comes back within 8 seconds', () => {
    recordZoom()
    talk()
    poll([], 6000)
    poll([zoom], 30_000)
    expect(detector.phase).toBe('recording')
  })

  it("ends on the app's call-ended screen", () => {
    recordZoom()
    detector.observe([{ ...zoom, ended: true }])
    expect(host.countdown?.reason).toBe('callEnded')
  })

  it('needs silence and a goodbye together', () => {
    recordZoom()
    poll([zoom], SILENCE_MS)
    detector.observe([zoom])
    expect(detector.phase).toBe('recording')
    detector.segment('Okay, thanks everyone, bye!')
    expect(detector.phase).toBe('ending')
    expect(host.countdown?.reason).toBe('quiet')
  })

  it('does not end on a goodbye while the other side keeps talking', () => {
    recordZoom()
    detector.segment('Thanks everyone, bye')
    for (let i = 0; i < 60; i++) {
      talk()
      poll([zoom])
    }
    expect(detector.phase).toBe('recording')
  })

  it('does not count silence when the other side is not being recorded', () => {
    recordZoom()
    detector.recordingChanged(true, { othersCaptured: false })
    detector.segment('bye then')
    poll([zoom], SILENCE_MS + 30_000)
    expect(detector.phase).toBe('recording')
  })

  it('pauses while hovered, and carries on after', () => {
    recordZoom()
    talk()
    poll([], 9000)
    host.clock.advance(5000)
    detector.setHover(true)
    expect(host.countdown).toMatchObject({ paused: true, remainingMs: COUNTDOWN_MS - 5000, endsAt: null })
    host.clock.advance(60_000)
    expect(host.stops).toBe(0)
    detector.setHover(false)
    expect(host.countdown?.paused).toBe(false)
    host.clock.advance(COUNTDOWN_MS - 5000)
    expect(host.stops).toBe(1)
  })

  it('does not stay paused for ever under a resting pointer', () => {
    recordZoom()
    talk()
    poll([], 9000)
    detector.setHover(true)
    host.clock.advance(MAX_HOVER_PAUSE_MS)
    expect(host.countdown?.paused).toBe(false)
    detector.setHover(true) // still there: no new pause
    host.clock.advance(COUNTDOWN_MS)
    expect(host.stops).toBe(1)
  })

  it('forgets the pointer once the banner has gone', () => {
    recordZoom()
    talk()
    poll([], 9000)
    detector.setHover(true)
    detector.keepRecording()
    poll([zoom], 3000)
    talk()
    poll([], 9000)
    expect(host.countdown?.paused).toBe(false)
  })

  it('starts paused when the pointer is already there', () => {
    recordZoom()
    detector.setHover(true)
    talk()
    poll([], 9000)
    expect(host.countdown?.paused).toBe(true)
  })

  it('"Keep recording" cancels, and the same signal is not raised again', () => {
    recordZoom()
    talk()
    poll([], 9000)
    detector.keepRecording()
    expect(detector.phase).toBe('recording')
    expect(host.countdown).toBeNull()
    talk()
    poll([], 60_000)
    expect(detector.phase).toBe('recording')
    expect(host.stops).toBe(0)
  })

  it('raises the signal again once it has cleared and come back', () => {
    recordZoom()
    talk()
    poll([], 9000)
    detector.keepRecording()
    poll([zoom], 6000) // rejoined
    talk()
    poll([], 9000) // and left again
    expect(detector.phase).toBe('ending')
  })

  it('cancels the countdown by itself when the call comes back', () => {
    recordZoom()
    talk()
    poll([], 9000)
    expect(detector.phase).toBe('ending')
    poll([zoom])
    expect(detector.phase).toBe('recording')
    host.clock.advance(COUNTDOWN_MS)
    expect(host.stops).toBe(0)
  })

  it('leaves a recording started by hand, with no call, alone', () => {
    detector.recordingChanged(true, { othersCaptured: true })
    poll([], SILENCE_MS + 30_000)
    detector.segment('bye')
    expect(detector.phase).toBe('recording')
  })

  it('links a call that starts after notes were started by hand, once it has lasted', () => {
    detector.recordingChanged(true, { othersCaptured: true })
    detector.observe([zoom])
    expect(host.offers).toEqual([])
    poll([zoom], LINK_AFTER_MS)
    talk()
    poll([], 9000)
    expect(host.countdown?.reason).toBe('micReleased')
  })

  it('does not take a voice message for the call, in notes started by hand', () => {
    const whatsapp: ActiveCall = { ...zoom, key: 'app:whatsapp', appId: 'whatsapp', label: 'WhatsApp' }
    detector.recordingChanged(true, { othersCaptured: true })
    poll([whatsapp], 12_000)
    talk()
    poll([], 60_000)
    expect(detector.phase).toBe('recording')
    expect(host.countdowns).toEqual([])
  })

  it('does not tie notes started by hand to a call already going on in the background', () => {
    detector.observe([slack])
    host.clock.advance(OFFER_MS) // the card went unanswered
    poll([slack], 60_000)
    detector.recordingChanged(true, { othersCaptured: true })
    talk()
    poll([], 60_000)
    expect(detector.phase).toBe('recording')
    expect(host.countdowns).toEqual([])
  })

  it('ties notes started by hand to the call whose card is up', () => {
    detector.observe([zoom])
    detector.recordingChanged(true, { othersCaptured: true }) // "Start" pressed in the app, not on the card
    expect(host.offer).toBeNull()
    talk()
    poll([], 9000)
    expect(host.countdown?.reason).toBe('micReleased')
  })

  it('never takes a call answered "Not this call"', () => {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'decline')
    detector.recordingChanged(true, { othersCaptured: true })
    poll([zoom], LINK_AFTER_MS + 3000)
    talk()
    poll([], 60_000)
    expect(host.countdowns).toEqual([])
  })
})

describe('a muted call app letting go of the microphone', () => {
  function recordZoom(): void {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
  }

  it('waits while the other side is still talking, up to the longer grace', () => {
    recordZoom()
    talk()
    poll([zoom], 3000)
    for (let elapsed = 0; elapsed < RELEASE_GRACE_MS - 6000; elapsed += 3000) {
      talk()
      poll([])
    }
    expect(detector.phase).toBe('recording')
    poll([], 6000)
    expect(host.countdown?.reason).toBe('micReleased')
  })

  it('carries on when the app takes the microphone back on unmuting', () => {
    recordZoom()
    poll([zoom], 3000)
    for (let i = 0; i < 6; i++) {
      talk()
      poll([])
    }
    poll([zoom], 30_000)
    expect(detector.phase).toBe('recording')
    expect(host.countdowns).toEqual([])
  })

  it('waits the longer grace when the other side is not recorded', () => {
    recordZoom()
    detector.recordingChanged(true, { othersCaptured: false })
    poll([], 15_000)
    expect(detector.phase).toBe('recording')
    poll([], RELEASE_GRACE_MS - 15_000)
    expect(host.countdown?.reason).toBe('micReleased')
  })
})

describe('detection switched off while notes run', () => {
  it('unlinks the call and starts no countdown', () => {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    host.current.detect = false
    detector.detectionOff()
    expect(detector.calls).toEqual([])
    detector.segment('thanks everyone, bye')
    host.clock.advance(SILENCE_MS + 60_000)
    detector.segment('bye bye')
    detector.observe([])
    expect(host.countdowns).toEqual([])
    expect(detector.phase).toBe('recording')
  })

  it('drops a countdown already running', () => {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    talk()
    poll([], 9000)
    expect(detector.phase).toBe('ending')
    host.current.detect = false
    detector.observe([])
    expect(detector.phase).toBe('recording')
    host.clock.advance(COUNTDOWN_MS)
    expect(host.stops).toBe(0)
  })
})

describe('the model vote', () => {
  it('asks the model when signals are mixed, and ends on its yes', async () => {
    host.current.smartStop = true
    let asked = 0
    host.vote = async () => {
      asked++
      return true
    }
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    talk()
    detector.segment('alright, bye everyone')
    await settle()
    expect(asked).toBe(1)
    expect(host.countdown?.reason).toBe('vote')
  })

  it('does not send the transcript on silence alone, and asks at most every few minutes', async () => {
    host.current.smartStop = true
    let asked = 0
    host.vote = async () => {
      asked++
      return false
    }
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    poll([zoom], SILENCE_MS + 30_000)
    await settle()
    expect(asked).toBe(0)
    talk()
    detector.segment('ok bye')
    await settle()
    expect(asked).toBe(1)
    talk()
    detector.segment('wait, one more thing')
    detector.segment('right, see you, bye')
    await settle()
    expect(asked).toBe(1)
    host.clock.advance(VOTE_INTERVAL_MS)
    talk()
    detector.segment('bye everyone')
    await settle()
    expect(asked).toBe(2)
  })

  it('does not ask while smart stop is off', () => {
    let asked = 0
    host.vote = async () => {
      asked++
      return true
    }
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    detector.segment('bye')
    expect(asked).toBe(0)
  })

  it('keeps recording on a no, and does not ask again about the same evidence', async () => {
    host.current.smartStop = true
    let asked = 0
    host.vote = async () => {
      asked++
      return false
    }
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    talk()
    detector.segment('bye')
    await settle()
    talk()
    poll([zoom], 120_000 - 3000)
    expect(asked).toBe(1)
    expect(detector.phase).toBe('recording')
  })
})

describe('switching calls', () => {
  it('ends the current notes when another call starts, then offers the new one', () => {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    talk()
    detector.observe([zoom, meet])
    expect(detector.phase).toBe('ending')
    expect(host.countdown).toMatchObject({ reason: 'switch', detail: 'You joined another call (Google Meet in Chrome)' })
    host.clock.advance(COUNTDOWN_MS)
    expect(host.stops).toBe(1)
    expect(host.offer).toMatchObject({ kind: 'call', call: { key: meet.key } })
  })

  it('starts the new call straight away with auto-start on', () => {
    host.current.autoStart = true
    detector.observe([zoom])
    talk()
    detector.observe([meet])
    host.clock.advance(COUNTDOWN_MS)
    expect(host.starts.map((start) => start.call?.key)).toEqual(['app:zoom', meet.key])
    expect(detector.phase).toBe('recording')
  })

  it('"Keep recording" stays on the first call and drops the offer for the second', () => {
    detector.observe([zoom])
    detector.respond(host.offer!.id, 'take')
    talk()
    detector.observe([zoom, meet])
    detector.keepRecording()
    talk()
    poll([zoom, meet], 30_000)
    expect(detector.phase).toBe('recording')
    expect(host.offers.filter(Boolean)).toHaveLength(1)
  })
})
