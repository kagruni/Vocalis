import {
  CallDetector,
  activeCalls,
  buildEndVotePrompt,
  matchCallToEvent,
  parseEndVote,
  type CallObservation,
  type CallOffer,
  type CallOfferAction,
  type DetectorClock,
  type EndCountdown,
  type TranscriptLine,
} from '@undertone/core/calls'
import type { LanguageModel } from '@undertone/core/providers'
import type { CalendarEvent, DeepPartial, MeetingState, Platform, Settings } from '@undertone/core/types'

/** How often the system is looked at while call detection is on. */
export const POLL_MS = 3000
/**
 * A look that has not finished by now is given up on, so a tool that hangs does not stop
 * detection for good. Each tool has its own, shorter, time limit; this is the backstop.
 */
export const POLL_WATCHDOG_MS = 10_000
/** How often the calendar is checked for an event about to start. */
const CALENDAR_POLL_MS = 20_000
/** An event with a call link this close to its start gets the card. */
const CALENDAR_LEAD_MS = 60_000
/** How much of the end of the transcript the model reads when voting. */
const VOTE_TRANSCRIPT_MS = 60_000

export interface CallServiceDeps {
  platform: Platform
  /** Looks at the system. `callsKnown`: a call is being followed, so its windows are worth reading. */
  probe: { observe(context?: { callsKnown: boolean }): Promise<CallObservation> }
  settings(): Settings
  updateSettings(patch: DeepPartial<Settings>): void
  /** Every calendar event in memory. */
  calendarEvents(): CalendarEvent[]
  /** Events with a call link starting within `withinMs`. */
  startingSoon(withinMs: number): CalendarEvent[]
  meetingState(): MeetingState
  startMeeting(options: { calendarEventId?: string }): Promise<unknown>
  stopMeeting(): Promise<void>
  /** Whether any meeting was ever recorded (not imported). */
  hasRecordedMeeting(): boolean
  languageModel(): LanguageModel | null
  /** The transcript of the meeting being recorded, oldest first. */
  transcript(): { speaker: 'me' | 'others'; endMs: number; text: string }[]
  showOffer(offer: CallOffer | null): void
  showCountdown(countdown: EndCountdown | null): void
  /** Detection switched itself off: say so, once. */
  announceSwitchedOff(): void
  clock?: DetectorClock
}

const systemClock: DetectorClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/**
 * Call detection in the desktop app: looks at the system every few seconds while it is on,
 * hands what it finds to the detector, and carries out what the detector decides (show the
 * card, start notes, count down, stop).
 */
export class CallService {
  readonly detector: CallDetector
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private calendarTimer: ReturnType<typeof setInterval> | null = null
  /** The look under way, if any; a new one waits for it unless it has hung. */
  private polling: { startedAt: number } | null = null
  private stopped = false
  private readonly clock: DetectorClock

  constructor(private readonly deps: CallServiceDeps) {
    const clock = deps.clock ?? systemClock
    this.clock = clock
    this.detector = new CallDetector({
      clock,
      settings: () => {
        const { detect, autoStart, smartStop, ignoredApps } = deps.settings().calls
        return { detect, autoStart, smartStop, ignoredApps }
      },
      stats: () => {
        const { ignoredOffers, acceptedOffers, autoStartOffered } = deps.settings().calls
        return { ignoredOffers, acceptedOffers, autoStartOffered }
      },
      saveStats: (patch) => deps.updateSettings({ calls: patch }),
      hasRecordedMeeting: () => deps.hasRecordedMeeting(),
      matchEvent: (call) => {
        const event = matchCallToEvent(call, deps.calendarEvents(), clock.now())
        return event ? { id: event.id, title: event.title } : null
      },
      showOffer: (offer) => deps.showOffer(offer),
      showCountdown: (countdown) => deps.showCountdown(countdown),
      startRecording: ({ eventId }) => {
        void deps.startMeeting(eventId ? { calendarEventId: eventId } : {}).catch(() => {
          // The meetings page and the pill say why notes could not start.
        })
      },
      stopRecording: () => void deps.stopMeeting().catch(() => {}),
      enableAutoStart: () => deps.updateSettings({ calls: { autoStart: true } }),
      switchOff: () => {
        deps.updateSettings({ calls: { detect: false, switchedOff: true } })
        deps.announceSwitchedOff()
      },
      vote: () => this.vote(),
    })
  }

  /** Starts looking. Safe to call again after settings change. */
  start(): void {
    this.stopped = false
    this.apply()
  }

  /** Starts or stops the polling to match the settings. */
  apply(): void {
    if (this.stopped) return
    const current = this.deps.settings()
    if (current.calls.detect && !this.pollTimer) {
      this.pollTimer = setInterval(() => void this.poll(), POLL_MS)
      void this.poll()
    } else if (!current.calls.detect && this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
      // Nothing more is seen: forget the calls, and leave notes being taken to run until stopped by hand.
      this.detector.detectionOff()
    }
    if (current.calendar.nudges && !this.calendarTimer) {
      this.calendarTimer = setInterval(() => this.checkCalendar(), CALENDAR_POLL_MS)
    } else if (!current.calendar.nudges && this.calendarTimer) {
      clearInterval(this.calendarTimer)
      this.calendarTimer = null
    }
  }

  stop(): void {
    this.stopped = true
    if (this.pollTimer) clearInterval(this.pollTimer)
    if (this.calendarTimer) clearInterval(this.calendarTimer)
    this.pollTimer = null
    this.calendarTimer = null
    this.detector.dispose()
  }

  /** One look at the system. Public for tests and for a check right after settings change. */
  async poll(): Promise<void> {
    const now = this.clock.now()
    // A look that has hung is abandoned: its answer, if it ever comes, is dropped.
    if (this.polling && now - this.polling.startedAt < POLL_WATCHDOG_MS) return
    const look = { startedAt: now }
    this.polling = look
    try {
      const observation = await this.deps.probe.observe({ callsKnown: this.detector.calls.length > 0 })
      if (this.polling === look && !this.stopped && this.deps.settings().calls.detect) {
        this.detector.observe(activeCalls(observation, this.deps.platform, this.detector.calls))
      }
    } catch {
      // A tool that misbehaves once is tried again on the next look.
    } finally {
      if (this.polling === look) this.polling = null
    }
  }

  checkCalendar(): void {
    if (!this.deps.settings().calendar.nudges || this.deps.meetingState().status !== 'idle') return
    for (const event of this.deps.startingSoon(CALENDAR_LEAD_MS)) {
      this.detector.calendarStarting({ id: event.id, title: event.title })
    }
  }

  /** Feed every change of the meeting recorder's state. */
  meetingStateChanged(state: MeetingState): void {
    if (state.status === 'recording') this.detector.recordingChanged(true, { othersCaptured: state.systemAudio })
    else if (state.status === 'idle' || state.status === 'processing') this.detector.recordingChanged(false)
  }

  /** A piece of the other side's audio (16-bit PCM). */
  othersAudio(pcm: Int16Array): void {
    let peak = 0
    for (let index = 0; index < pcm.length; index += 4) {
      const sample = Math.abs(pcm[index]!)
      if (sample > peak) peak = sample
    }
    this.detector.othersLevel(peak / 32768)
  }

  segment(text: string): void {
    this.detector.segment(text)
  }

  respond(offerId: string, action: CallOfferAction): void {
    this.detector.respond(offerId, action)
  }

  hover(hovered: boolean): void {
    this.detector.setHover(hovered)
  }

  keepRecording(): void {
    this.detector.keepRecording()
  }

  private async vote(): Promise<boolean> {
    const model = this.deps.languageModel()
    if (!model) return false
    const segments = this.deps.transcript()
    const lastEnd = segments.at(-1)?.endMs ?? 0
    const lines: TranscriptLine[] = segments
      .filter((segment) => segment.endMs >= lastEnd - VOTE_TRANSCRIPT_MS)
      .map((segment) => ({ speaker: segment.speaker === 'me' ? 'Me' : 'Others', text: segment.text }))
    if (lines.length === 0) return false
    try {
      return parseEndVote(await model.complete(buildEndVotePrompt(lines), { effort: 'low', timeoutMs: 20_000 }))
    } catch {
      return false
    }
  }
}
