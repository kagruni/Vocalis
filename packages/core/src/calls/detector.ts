import type { ActiveCall } from './activeCalls'
import { endsWithSignOff } from './signOff'

/** A call that has not been seen for this long has ended (the app let go of the microphone). */
export const CALL_GONE_MS = 8_000
/**
 * Some apps let go of the microphone while muted. The call being recorded counts as over once it
 * has been gone this long, or after `CALL_GONE_MS` if the other side has made no sound since.
 */
export const RELEASE_GRACE_MS = 30_000
/**
 * A call that shows up while notes are running without a call of their own (started by hand, or
 * from the calendar) becomes theirs once it has lasted this long. A voice message, or an app
 * that grabs the microphone for a moment, does not.
 */
export const LINK_AFTER_MS = 30_000
/** How long the "Meeting detected" card stays up. */
export const OFFER_MS = 20_000
/** The countdown before notes end on their own. */
export const COUNTDOWN_MS = 15_000
/**
 * Pointing at the banner holds the countdown, but not forever: a pointer left resting there
 * after the call should not keep notes running all evening.
 */
export const MAX_HOVER_PAUSE_MS = 60_000
/** The other side has been quiet this long: a medium sign that the call is over. */
export const SILENCE_MS = 2 * 60_000
/** After this many unanswered or declined cards, with nothing ever recorded, detection switches off. */
export const IGNORED_OFFER_LIMIT = 35
/** The card offers auto-start once this many cards have been accepted. */
export const AUTO_START_OFFER_AFTER = 3
/** Peak level on the other side's channel that counts as someone speaking. */
export const SOUND_LEVEL = 0.01
/** The model is asked at most this often. */
export const VOTE_INTERVAL_MS = 3 * 60_000

export interface DetectorClock {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface CallDetectorSettings {
  detect: boolean
  autoStart: boolean
  smartStop: boolean
  /** Call app ids, or `web:<service>` for calls in the browser, never to offer. */
  ignoredApps: string[]
}

/** Counts kept across restarts. */
export interface CallDetectorStats {
  ignoredOffers: number
  acceptedOffers: number
  autoStartOffered: boolean
}

export interface CallEventRef {
  id: string
  title: string
}

/** What the card shows. */
export interface CallOffer {
  id: string
  /** `autoStart` is the follow-up asking whether to take notes for every call. */
  kind: 'call' | 'calendar' | 'autoStart'
  call: { key: string; label: string; appId: string } | null
  event: CallEventRef | null
  /** Epoch ms at which the card goes away by itself. */
  expiresAt: number
  /** Whether "Always take notes" is offered. */
  canAlways: boolean
}

export type CallOfferAction = 'take' | 'decline' | 'always' | 'enableAutoStart' | 'notNow'

export type EndReason = 'micReleased' | 'tabClosed' | 'callEnded' | 'quiet' | 'vote' | 'switch'

/** The banner shown before notes end by themselves. */
export interface EndCountdown {
  reason: EndReason
  /** Why, in a few words: "Zoom let go of the microphone". */
  detail: string
  /** When it runs out; `null` while paused. */
  endsAt: number | null
  remainingMs: number
  paused: boolean
}

export interface StartRequest {
  call: ActiveCall | null
  eventId: string | null
}

export interface CallDetectorHost {
  clock: DetectorClock
  settings(): CallDetectorSettings
  stats(): CallDetectorStats
  saveStats(patch: Partial<CallDetectorStats>): void
  /** Whether any meeting was ever recorded (not imported) on this install. */
  hasRecordedMeeting(): boolean
  /** The calendar event a call belongs to, if any. */
  matchEvent(call: ActiveCall): CallEventRef | null
  showOffer(offer: CallOffer | null): void
  showCountdown(countdown: EndCountdown | null): void
  /** Begins taking notes. The host reports the recording through `recordingChanged`. */
  startRecording(request: StartRequest): void
  stopRecording(): void
  /** Turns `autoStart` on in settings. */
  enableAutoStart(): void
  /** Detection gave up after too many ignored cards: switch it off and say so, once. */
  switchOff(): void
  /** Asks the cleanup model whether the call is over. Only called when `smartStop` is on. */
  vote?(): Promise<boolean>
}

type Signal = 'gone' | 'callEnded' | 'switch' | 'silence' | 'signOff'

const WEIGHT: Record<Signal, number> = { gone: 3, callEnded: 3, switch: 3, silence: 2, signOff: 1 }
/** A strong signal, or a medium and a weak one together, starts the countdown. */
const END_SCORE = 3

interface Tracked {
  call: ActiveCall
  firstSeen: number
  lastSeen: number
  /** The card was shown for this call, or it needed none. One offer per call. */
  offered: boolean
  /** "Not this call": never taken for the call being recorded. */
  declined: boolean
}

interface Countdown {
  reason: EndReason
  detail: string
  remainingMs: number
  endsAt: number | null
  timer: unknown
  /** Ends a pause that has gone on too long. */
  pauseTimer: unknown
}

export type CallDetectorPhase = 'idle' | 'offered' | 'recording' | 'ending'

/**
 * Decides when to offer notes for a call, and when a recorded call is over.
 *
 * Idle → offered (the card is up) → recording → ending (the countdown) → idle. The host feeds
 * it what it sees: the calls going on (`observe`, every few seconds), calendar events about to
 * start, the recording starting and stopping, the other side's loudness and the transcript.
 * It does nothing on its own except through its clock's timers.
 */
export class CallDetector {
  private readonly tracked = new Map<string, Tracked>()
  private offer: CallOffer | null = null
  private offerTimer: unknown = null
  private offerCount = 0
  /** Calendar events already offered, by card or through a call that matched them. */
  private readonly offeredEvents = new Set<string>()

  private recording = false
  /** The call being recorded, by key; `null` for a recording that is not of a detected call. */
  private linkedKey: string | null = null
  private linkedLabel = ''
  private linkedSource: ActiveCall['source'] = 'app'
  /** When the linked call was last seen, once it has stopped being seen; `null` while it is on. */
  private linkedGoneSince: number | null = null
  /** The linked call has been gone long enough to count as over; it stays so until it comes back. */
  private linkedOverSeen = false
  /** Notes this detector asked for, about to start: the call and calendar event they are for. */
  private pendingStart: { key: string | null; eventId: string | null } | null = null
  /** The calendar event the notes being taken were started for, from the card. */
  private recordingEvent: string | null = null
  private recordingStartedAt = 0
  /** A different call that began while this one was being recorded. */
  private pendingSwitch: ActiveCall | null = null
  private othersCaptured = false
  private lastOthersSound = 0
  private recentSegments: string[] = []

  private countdown: Countdown | null = null
  private hovered = false
  /** The pointer has rested on the banner past the limit; it no longer holds it until it leaves. */
  private hoverSpent = false
  /** Signals the user answered "Keep recording" to, ignored until they clear. */
  private dismissed = new Set<Signal>()
  private stopping = false
  private voting = false
  private lastVote: { key: string; at: number } | null = null

  constructor(private readonly host: CallDetectorHost) {}

  get phase(): CallDetectorPhase {
    if (this.countdown) return 'ending'
    if (this.recording) return 'recording'
    return this.offer ? 'offered' : 'idle'
  }

  get currentOffer(): CallOffer | null {
    return this.offer
  }

  get currentCountdown(): EndCountdown | null {
    return this.countdown ? this.describeCountdown(this.countdown) : null
  }

  /** The call being recorded, when the recording is of a detected call that is still seen. */
  get linkedCall(): ActiveCall | null {
    return this.recording && this.linkedKey ? (this.tracked.get(this.linkedKey)?.call ?? null) : null
  }

  /** The calls going on right now, as last observed. */
  get calls(): ActiveCall[] {
    return [...this.tracked.values()].map((entry) => entry.call)
  }

  /** What the system shows right now. Call every few seconds while detection is on. */
  observe(calls: ActiveCall[]): void {
    const now = this.host.clock.now()
    const fresh: ActiveCall[] = []
    for (const call of calls) {
      const entry = this.tracked.get(call.key)
      if (entry) {
        entry.call = call
        entry.lastSeen = now
      } else {
        this.tracked.set(call.key, { call, firstSeen: now, lastSeen: now, offered: false, declined: false })
        fresh.push(call)
      }
    }
    for (const [key, entry] of this.tracked) {
      if (now - entry.lastSeen < CALL_GONE_MS) continue
      this.tracked.delete(key)
      if (this.offer?.call?.key === key) this.closeOffer()
      if (key === this.linkedKey) this.linkedGoneSince = entry.lastSeen
      if (this.pendingSwitch?.key === key) this.pendingSwitch = null
    }

    const settings = this.host.settings()
    if (!settings.detect) {
      this.detectionOff()
      return
    }
    for (const call of fresh) {
      const entry = this.tracked.get(call.key)
      if (!entry) continue
      if (this.isIgnored(call, settings)) {
        entry.offered = true
        continue
      }
      if (this.recording) this.joinedWhileRecording(entry)
    }
    if (this.recording && this.linkedKey === null) this.linkLateCall()
    if (!this.recording) this.offerNext()
    this.evaluate()
  }

  /**
   * Detection was switched off. Calls are forgotten, the notes being taken are no longer tied to
   * one, and nothing about them ends the notes. A calendar card stays: that has its own setting.
   */
  detectionOff(): void {
    this.tracked.clear()
    if (this.offer?.kind === 'call') this.closeOffer()
    this.pendingSwitch = null
    this.link(null)
    this.clearCountdown()
  }

  /** A calendar event with a call link is about to start. */
  calendarStarting(event: CallEventRef): void {
    if (this.recording || this.offer || this.offeredEvents.has(event.id)) return
    this.offeredEvents.add(event.id)
    this.showOffer({ kind: 'calendar', call: null, event, canAlways: false })
  }

  /** The user pressed a button on the card. */
  respond(offerId: string, action: CallOfferAction): void {
    const offer = this.offer
    if (!offer || offer.id !== offerId) return
    if (offer.kind === 'autoStart') {
      if (action === 'enableAutoStart' || action === 'always') this.host.enableAutoStart()
      this.closeOffer()
      return
    }
    if (action === 'decline') {
      const entry = offer.call ? this.tracked.get(offer.call.key) : undefined
      if (entry) entry.declined = true
      this.closeOffer()
      this.countIgnored()
      this.offerNext()
      return
    }
    if (action !== 'take' && action !== 'always') return
    const call = offer.call ? (this.tracked.get(offer.call.key)?.call ?? null) : null
    const accepted = this.host.stats().acceptedOffers + 1
    this.host.saveStats({ acceptedOffers: accepted })
    this.closeOffer()
    if (action === 'always') this.host.enableAutoStart()
    this.start(call, offer.event?.id ?? null)
    const { autoStartOffered } = this.host.stats()
    if (action === 'take' && accepted >= AUTO_START_OFFER_AFTER && !autoStartOffered && !this.host.settings().autoStart) {
      this.host.saveStats({ autoStartOffered: true })
      this.showOffer({ kind: 'autoStart', call: null, event: null, canAlways: false })
    }
  }

  /** The meeting recorder started or stopped, whoever asked it to. */
  recordingChanged(recording: boolean, info: { othersCaptured?: boolean } = {}): void {
    const now = this.host.clock.now()
    if (recording) {
      if (!this.recording) {
        this.recording = true
        this.stopping = false
        this.dismissed.clear()
        this.recentSegments = []
        this.lastVote = null
        this.lastOthersSound = now
        this.recordingStartedAt = now
        this.recordingEvent = this.pendingStart?.eventId ?? null
        this.link(this.callAtStart())
        this.pendingStart = null
        if (this.offer && this.offer.kind !== 'autoStart') this.closeOffer()
      }
      this.othersCaptured = info.othersCaptured ?? this.othersCaptured
      return
    }
    if (!this.recording) {
      // Notes asked for here never started; do not tie a later recording to that call.
      this.pendingStart = null
      return
    }
    this.recording = false
    this.stopping = false
    this.othersCaptured = false
    this.recordingEvent = null
    this.link(null)
    this.clearCountdown()
    const next = this.pendingSwitch
    this.pendingSwitch = null
    if (next) {
      const entry = this.tracked.get(next.key)
      if (entry) entry.offered = false
    }
    this.offerNext()
  }

  /** The loudest sample in a piece of the other side's audio. */
  othersLevel(peak: number): void {
    if (peak >= SOUND_LEVEL) this.lastOthersSound = this.host.clock.now()
  }

  /** A new piece of transcript, from either side. */
  segment(text: string): void {
    if (!this.recording || !text.trim()) return
    this.recentSegments = [...this.recentSegments, text].slice(-2)
    if (this.host.settings().detect) this.evaluate()
  }

  /** The pointer is over the countdown banner: hold it there. */
  setHover(hovered: boolean): void {
    this.hovered = hovered
    if (!hovered) this.hoverSpent = false
    const countdown = this.countdown
    if (!countdown) return
    const now = this.host.clock.now()
    if (hovered && !this.hoverSpent && countdown.endsAt !== null) {
      countdown.remainingMs = Math.max(0, countdown.endsAt - now)
      countdown.endsAt = null
      this.host.clock.clearTimeout(countdown.timer)
      countdown.timer = null
      this.holdCountdown(countdown)
      this.emitCountdown()
    } else if (!hovered && countdown.endsAt === null) {
      this.runCountdown(countdown)
      this.emitCountdown()
    }
  }

  /** "Keep recording": the countdown stops, and what started it is not raised again until it clears. */
  keepRecording(): void {
    if (!this.countdown) return
    for (const signal of this.rawSignals()) this.dismissed.add(signal)
    if (this.countdown.reason === 'switch') this.pendingSwitch = null
    this.lastVote = { key: this.voteKey(), at: this.host.clock.now() }
    this.clearCountdown()
  }

  /** Closes the card and stops every timer. */
  dispose(): void {
    this.closeOffer()
    this.clearCountdown()
  }

  // Offers

  private isIgnored(call: ActiveCall, settings: CallDetectorSettings): boolean {
    return settings.ignoredApps.some((id) => id === call.appId || (call.service !== null && id === `web:${call.service}`))
  }

  /** Whether a call may be taken for the one being recorded, without the user having said so. */
  private linkable(entry: Tracked, settings = this.host.settings()): boolean {
    return settings.detect && !entry.declined && !this.isIgnored(entry.call, settings)
  }

  /**
   * The call notes that are starting are for: the one they were started for from its card, the
   * one whose card is up when notes are started some other way, or, for notes started from a
   * calendar card, a call that belongs to that event. Any other call going on is left alone:
   * notes started by hand are never ended because a call the user did not pick went away.
   */
  private callAtStart(): Tracked | null {
    const pending = this.pendingStart
    if (pending?.key) return this.tracked.get(pending.key) ?? null
    if (!pending && this.offer?.kind === 'call' && this.offer.call) {
      const entry = this.tracked.get(this.offer.call.key)
      if (entry && this.linkable(entry)) return entry
    }
    if (pending?.eventId) {
      const settings = this.host.settings()
      const matching = [...this.tracked.values()].filter(
        (entry) => this.linkable(entry, settings) && this.host.matchEvent(entry.call)?.id === pending.eventId,
      )
      return matching.at(-1) ?? null
    }
    return null
  }

  /** Notes without a call of their own take a call that began after them, once it has lasted. */
  private linkLateCall(): void {
    const now = this.host.clock.now()
    const settings = this.host.settings()
    for (const entry of this.tracked.values()) {
      if (entry.firstSeen < this.recordingStartedAt || !this.linkable(entry, settings)) continue
      const forEvent = this.recordingEvent !== null && this.host.matchEvent(entry.call)?.id === this.recordingEvent
      if (!forEvent && now - entry.firstSeen < LINK_AFTER_MS) continue
      this.link(entry)
      return
    }
  }

  /** Offers the first call that has not had its card yet, if no card is up. */
  private offerNext(): void {
    if (this.recording || (this.offer && this.offer.kind !== 'calendar')) return
    const settings = this.host.settings()
    if (!settings.detect) return
    for (const entry of this.tracked.values()) {
      if (entry.offered) continue
      if (this.isIgnored(entry.call, settings)) {
        entry.offered = true
        continue
      }
      entry.offered = true
      const event = this.host.matchEvent(entry.call)
      // The calendar card for this meeting was already answered (or ignored); one offer per call.
      if (event && this.offeredEvents.has(event.id) && this.offer?.event?.id !== event.id) continue
      if (event) this.offeredEvents.add(event.id)
      if (settings.autoStart) {
        this.closeOffer()
        this.start(entry.call, event?.id ?? null)
        return
      }
      this.showOffer({
        kind: 'call',
        call: { key: entry.call.key, label: entry.call.label, appId: entry.call.appId },
        event,
        canAlways: true,
      })
      return
    }
  }

  private showOffer(offer: Omit<CallOffer, 'id' | 'expiresAt'>): void {
    this.closeOffer()
    const shown: CallOffer = { ...offer, id: `offer-${++this.offerCount}`, expiresAt: this.host.clock.now() + OFFER_MS }
    this.offer = shown
    this.offerTimer = this.host.clock.setTimeout(() => this.expire(shown.id), OFFER_MS)
    this.host.showOffer(shown)
  }

  private expire(offerId: string): void {
    const offer = this.offer
    if (!offer || offer.id !== offerId) return
    this.closeOffer()
    if (offer.kind !== 'autoStart') this.countIgnored()
    this.offerNext()
  }

  private closeOffer(): void {
    if (this.offerTimer !== null) this.host.clock.clearTimeout(this.offerTimer)
    this.offerTimer = null
    if (!this.offer) return
    this.offer = null
    this.host.showOffer(null)
  }

  private countIgnored(): void {
    const ignored = this.host.stats().ignoredOffers + 1
    this.host.saveStats({ ignoredOffers: ignored })
    if (ignored >= IGNORED_OFFER_LIMIT && !this.host.hasRecordedMeeting()) {
      this.closeOffer()
      this.host.switchOff()
    }
  }

  private start(call: ActiveCall | null, eventId: string | null): void {
    this.pendingStart = { key: call?.key ?? null, eventId }
    this.host.startRecording({ call, eventId })
  }

  // Recording

  private link(entry: Tracked | null): void {
    if (entry) entry.offered = true
    this.linkedKey = entry?.call.key ?? null
    this.linkedLabel = entry?.call.label ?? ''
    this.linkedSource = entry?.call.source ?? 'app'
    this.linkedGoneSince = null
    this.linkedOverSeen = false
  }

  /**
   * A call showed up while notes were being taken. Without a call of their own, the notes take it
   * once it has lasted (`linkLateCall`); otherwise it is the same call back, or another call.
   */
  private joinedWhileRecording(entry: Tracked): void {
    entry.offered = true
    if (this.linkedKey === null) return
    if (entry.call.key === this.linkedKey) {
      // The same call came back (rejoined, or the microphone was only let go for a moment).
      this.linkedGoneSince = null
      this.linkedOverSeen = false
    } else if (!this.pendingSwitch) {
      this.pendingSwitch = entry.call
    }
  }

  /**
   * The call being recorded has let go of the microphone (or its page has gone) long enough:
   * `RELEASE_GRACE_MS`, or `CALL_GONE_MS` with nothing heard from the other side since. Some
   * apps let go while muted, and the other side carries on talking.
   */
  private linkedOver(): boolean {
    const since = this.linkedGoneSince
    if (since === null) return false
    if (this.linkedOverSeen) return true
    const absent = this.host.clock.now() - since
    this.linkedOverSeen =
      absent >= RELEASE_GRACE_MS || (this.othersCaptured && absent >= CALL_GONE_MS && this.lastOthersSound <= since)
    return this.linkedOverSeen
  }

  private rawSignals(): Set<Signal> {
    const signals = new Set<Signal>()
    if (!this.recording || this.stopping) return signals
    if (this.linkedKey !== null) {
      if (this.linkedOver()) signals.add('gone')
      else if (this.tracked.get(this.linkedKey)?.call.ended) signals.add('callEnded')
      if (this.othersCaptured && this.host.clock.now() - this.lastOthersSound >= SILENCE_MS) signals.add('silence')
      if (this.recentSegments.some(endsWithSignOff)) signals.add('signOff')
    }
    if (this.pendingSwitch) signals.add('switch')
    return signals
  }

  private evaluate(): void {
    const raw = this.rawSignals()
    for (const signal of this.dismissed) if (!raw.has(signal)) this.dismissed.delete(signal)
    const signals = [...raw].filter((signal) => !this.dismissed.has(signal))
    const score = signals.reduce((sum, signal) => sum + WEIGHT[signal], 0)
    const strong = signals.find((signal) => WEIGHT[signal] >= END_SCORE)

    if (this.countdown) {
      // What started the countdown went away (the call came back, someone spoke): carry on.
      const stillEnding = score >= END_SCORE || (this.countdown.reason === 'vote' && score > 0)
      if (!stillEnding) this.clearCountdown()
      return
    }
    if (score >= END_SCORE) {
      this.startCountdown(strong ? this.reasonFor(strong) : 'quiet')
      return
    }
    // Silence alone is not enough to send the transcript off: someone has said goodbye, or the
    // call app let go of the microphone (and "Keep recording" was pressed on that).
    const worthAsking = signals.includes('signOff') || raw.has('gone')
    if (worthAsking && this.host.settings().smartStop && this.host.vote) this.maybeVote()
  }

  private reasonFor(signal: Signal): EndReason {
    if (signal === 'switch') return 'switch'
    if (signal === 'callEnded') return 'callEnded'
    return this.linkedSource === 'browser' ? 'tabClosed' : 'micReleased'
  }

  private voteKey(): string {
    return `${[...this.rawSignals()].sort().join(',')}|${this.recentSegments.join('\n')}`
  }

  /** Mixed signals: ask the model, at most once every few minutes and once per piece of evidence. */
  private maybeVote(): void {
    const vote = this.host.vote
    if (!vote || this.voting) return
    const now = this.host.clock.now()
    const key = this.voteKey()
    if (this.lastVote && (this.lastVote.key === key || now - this.lastVote.at < VOTE_INTERVAL_MS)) return
    this.lastVote = { key, at: now }
    this.voting = true
    vote.call(this.host).then(
      (ended) => {
        this.voting = false
        if (!ended || !this.recording || this.countdown || this.stopping) return
        if (this.voteKey() !== key) return // the evidence changed while the model was thinking
        this.startCountdown('vote')
      },
      () => {
        this.voting = false
      },
    )
  }

  // Countdown

  private startCountdown(reason: EndReason): void {
    const countdown: Countdown = {
      reason,
      detail: this.detailFor(reason),
      remainingMs: COUNTDOWN_MS,
      endsAt: null,
      timer: null,
      pauseTimer: null,
    }
    this.countdown = countdown
    if (this.hovered && !this.hoverSpent) this.holdCountdown(countdown)
    else this.runCountdown(countdown)
    this.emitCountdown()
  }

  /** Paused under the pointer, until it leaves or the pause has lasted too long. */
  private holdCountdown(countdown: Countdown): void {
    countdown.pauseTimer = this.host.clock.setTimeout(() => {
      if (this.countdown !== countdown || countdown.endsAt !== null) return
      this.hoverSpent = true
      this.runCountdown(countdown)
      this.emitCountdown()
    }, MAX_HOVER_PAUSE_MS)
  }

  private runCountdown(countdown: Countdown): void {
    if (countdown.pauseTimer !== null) this.host.clock.clearTimeout(countdown.pauseTimer)
    countdown.pauseTimer = null
    countdown.endsAt = this.host.clock.now() + countdown.remainingMs
    countdown.timer = this.host.clock.setTimeout(() => this.finishCountdown(countdown), countdown.remainingMs)
  }

  private finishCountdown(countdown: Countdown): void {
    if (this.countdown !== countdown) return
    this.countdown = null
    this.resetHover()
    this.stopping = true
    this.host.showCountdown(null)
    this.host.stopRecording()
  }

  private clearCountdown(): void {
    const countdown = this.countdown
    if (!countdown) return
    if (countdown.timer !== null) this.host.clock.clearTimeout(countdown.timer)
    if (countdown.pauseTimer !== null) this.host.clock.clearTimeout(countdown.pauseTimer)
    this.countdown = null
    this.resetHover()
    this.host.showCountdown(null)
  }

  /** The banner is gone, and the pointer with it; the next banner starts fresh. */
  private resetHover(): void {
    this.hovered = false
    this.hoverSpent = false
  }

  private emitCountdown(): void {
    if (this.countdown) this.host.showCountdown(this.describeCountdown(this.countdown))
  }

  private describeCountdown(countdown: Countdown): EndCountdown {
    return {
      reason: countdown.reason,
      detail: countdown.detail,
      endsAt: countdown.endsAt,
      remainingMs: countdown.endsAt === null ? countdown.remainingMs : Math.max(0, countdown.endsAt - this.host.clock.now()),
      paused: countdown.endsAt === null,
    }
  }

  private detailFor(reason: EndReason): string {
    const label = this.linkedLabel || 'The call app'
    switch (reason) {
      case 'micReleased':
        return `${label} let go of the microphone`
      case 'tabClosed':
        return 'The call tab was closed'
      case 'callEnded':
        return `${label} shows the call has ended`
      case 'quiet':
        return 'Goodbyes said, and the other side has gone quiet'
      case 'vote':
        return 'It sounds like the call is over'
      case 'switch':
        return `You joined another call${this.pendingSwitch ? ` (${this.pendingSwitch.label})` : ''}`
    }
  }
}
