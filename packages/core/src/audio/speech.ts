// Real-time pause detection for streaming transcription, built on the same loudness measure and
// threshold as the chunker's pause finder: a 100 ms window quieter than `PAUSE_LEVEL` is a pause.

import { PAUSE_FRAME_MS, PAUSE_LEVEL, rms } from './chunker'
import { SAMPLE_RATE } from './wav'

const FRAME_SAMPLES = Math.round((PAUSE_FRAME_MS / 1000) * SAMPLE_RATE)
const toMs = (samples: number): number => Math.round((samples / SAMPLE_RATE) * 1000)
const framesFor = (ms: number): number => Math.max(1, Math.round(ms / PAUSE_FRAME_MS))

export type GateEvent =
  /** Speech (with padding) to send on. */
  | { type: 'audio'; pcm: Int16Array }
  /** The turn the audio since the last commit belongs to has ended, at a pause. */
  | { type: 'commit'; startMs: number; endMs: number }

export interface SpeechGateOptions {
  /** Quiet audio kept either side of speech, so word onsets and tails are not clipped. */
  padMs: number
  /** This much quiet ends a turn. */
  pauseMs: number
  /** A noise has to stay above the pause level this long before it counts as speech. */
  minSpeechMs: number
  /** A turn this long is committed even without a pause, so finals keep up. */
  maxTurnMs: number
  /**
   * When a turn reaches `maxTurnMs`, it is cut at the quietest 100 ms of its last this-many
   * milliseconds, so the cut falls between words rather than through one. That stretch is held
   * back until the cut is made.
   */
  cutWindowMs: number
}

const GATE_DEFAULTS: SpeechGateOptions = { padMs: 300, pauseMs: 600, minSpeechMs: 200, maxTurnMs: 30_000, cutWindowMs: 2500 }

interface GateTurn {
  /** Recording position of the turn's first sample (its leading padding). */
  startSample: number
  /** Samples of the turn sent (or, while unconfirmed, held) so far, not counting `trailing`. */
  samples: number
  confirmed: boolean
  speechFrames: number
  /** Frames held back until speech is confirmed. */
  held: Int16Array[]
  /** Quiet frames after the latest speech; sent if speech resumes, trimmed to padding if not. */
  trailing: Int16Array[]
  /** Confirmed audio in the last `cutWindowMs` before `maxTurnMs`, held back in case the turn is cut in it. */
  lookback: Int16Array[]
}

/**
 * Passes on only the stretches of a channel that contain speech, plus a little padding, and
 * says where each turn ends. A meeting's two channels are each mostly silence, and a streaming
 * service bills for every second it is sent. Turn times come from our own sample count, since
 * the service returns none.
 */
export class SpeechGate {
  private readonly options: SpeechGateOptions
  private partial: Int16Array = new Int16Array(0)
  /** Samples fully processed (whole frames). */
  private position = 0
  /** The most recent quiet frames, kept as leading padding for the next turn. */
  private preroll: Int16Array[] = []
  private turn: GateTurn | null = null

  constructor(options: Partial<SpeechGateOptions> = {}) {
    this.options = { ...GATE_DEFAULTS, ...options }
  }

  push(pcm: Int16Array): GateEvent[] {
    const events: GateEvent[] = []
    let buffer = pcm
    if (this.partial.length > 0) {
      buffer = new Int16Array(this.partial.length + pcm.length)
      buffer.set(this.partial)
      buffer.set(pcm, this.partial.length)
    }
    let offset = 0
    for (; offset + FRAME_SAMPLES <= buffer.length; offset += FRAME_SAMPLES) {
      this.frame(buffer.subarray(offset, offset + FRAME_SAMPLES), events)
    }
    this.partial = buffer.slice(offset)
    return merge(events)
  }

  /** Ends the recording: commits a turn still in progress, with its trailing padding. */
  flush(): GateEvent[] {
    const events: GateEvent[] = []
    const turn = this.turn
    if (turn?.confirmed) {
      if (this.partial.length > 0) turn.trailing.push(this.partial)
      this.close(turn, events)
    }
    this.position += this.partial.length
    this.partial = new Int16Array(0)
    this.turn = null
    this.preroll = []
    return merge(events)
  }

  private frame(frame: Int16Array, events: GateEvent[]): void {
    const frameStart = this.position
    this.position += frame.length
    this.step(frame, frameStart, events)
  }

  /** Handles one frame that starts at `frameStart` in the recording. */
  private step(frame: Int16Array, frameStart: number, events: GateEvent[]): void {
    const speech = rms(frame, 0, frame.length) >= PAUSE_LEVEL
    const turn = this.turn

    if (!turn) {
      if (!speech) {
        this.remember(frame)
        return
      }
      const lead = this.preroll
      this.preroll = []
      const leadSamples = lead.reduce((total, part) => total + part.length, 0)
      this.turn = {
        startSample: frameStart - leadSamples,
        samples: leadSamples + frame.length,
        confirmed: false,
        speechFrames: 1,
        held: [...lead, frame],
        trailing: [],
        lookback: [],
      }
      this.confirmIfReady(this.turn, events)
      return
    }

    if (speech) {
      turn.speechFrames++
      // A pause too short to end the turn is part of it.
      this.extend(turn, turn.trailing, events)
      turn.trailing = []
      this.extend(turn, [frame], events)
      this.confirmIfReady(turn, events)
    } else {
      turn.trailing.push(frame)
    }

    if (turn.trailing.length >= framesFor(this.options.pauseMs)) {
      if (turn.confirmed) {
        this.close(turn, events)
      } else {
        // A click or a cough: never sent, so nothing to commit.
        for (const part of [...turn.held, ...turn.trailing]) this.remember(part)
      }
      this.turn = null
      return
    }

    if (turn.confirmed && turn.samples + sum(turn.trailing) >= this.maxTurnSamples) this.cut(turn, events)
  }

  private get maxTurnSamples(): number {
    return Math.round((this.options.maxTurnMs / 1000) * SAMPLE_RATE)
  }

  /**
   * A long run without a pause: commit at the quietest frame of the held-back window and carry
   * on. What follows the cut is fed through again, so it becomes a turn of its own only if it
   * has speech; a turn of nothing but padding is never committed.
   */
  private cut(turn: GateTurn, events: GateEvent[]): void {
    this.extend(turn, turn.trailing, events)
    turn.trailing = []
    const candidates = turn.lookback
    turn.lookback = []
    let quietest = candidates.length - 1
    let quietestLevel = Infinity
    candidates.forEach((part, index) => {
      const level = rms(part, 0, part.length)
      // Near-ties go to the later frame, which keeps the turn longer.
      if (level <= quietestLevel * 1.05) {
        quietest = index
        quietestLevel = Math.min(level, quietestLevel)
      }
    })
    const kept = candidates.slice(0, quietest + 1)
    const rest = candidates.slice(quietest + 1)
    for (const part of kept) events.push({ type: 'audio', pcm: part })
    const end = turn.startSample + turn.samples - sum(rest)
    events.push({ type: 'commit', startMs: toMs(turn.startSample), endMs: toMs(end) })
    this.turn = null
    this.preroll = []
    let at = end
    for (const part of rest) {
      this.step(part, at, events)
      at += part.length
    }
  }

  private extend(turn: GateTurn, frames: Int16Array[], events: GateEvent[]): void {
    const windowStart = this.maxTurnSamples - Math.round((this.options.cutWindowMs / 1000) * SAMPLE_RATE)
    for (const part of frames) {
      turn.samples += part.length
      if (!turn.confirmed) turn.held.push(part)
      else if (turn.samples > windowStart) turn.lookback.push(part)
      else events.push({ type: 'audio', pcm: part })
    }
  }

  private confirmIfReady(turn: GateTurn, events: GateEvent[]): void {
    if (turn.confirmed || turn.speechFrames < framesFor(this.options.minSpeechMs)) return
    turn.confirmed = true
    const held = turn.held
    turn.held = []
    turn.samples -= sum(held)
    this.extend(turn, held, events)
  }

  /** Sends audio held back for a cut that is not coming. */
  private releaseLookback(turn: GateTurn, events: GateEvent[]): void {
    for (const part of turn.lookback) events.push({ type: 'audio', pcm: part })
    turn.lookback = []
  }

  /** Sends the trailing padding and commits. Leftover quiet becomes the next turn's lead. */
  private close(turn: GateTurn, events: GateEvent[]): void {
    let padding = Math.round((this.options.padMs / 1000) * SAMPLE_RATE)
    const rest: Int16Array[] = []
    for (const part of turn.trailing) {
      if (padding <= 0) {
        rest.push(part)
        continue
      }
      const take = Math.min(padding, part.length)
      this.extend(turn, [part.subarray(0, take)], events)
      padding -= take
      if (take < part.length) rest.push(part.subarray(take))
    }
    turn.trailing = []
    this.releaseLookback(turn, events)
    events.push({ type: 'commit', startMs: toMs(turn.startSample), endMs: toMs(turn.startSample + turn.samples) })
    for (const part of rest) this.remember(part)
  }

  private remember(frame: Int16Array): void {
    this.preroll.push(frame)
    const keep = Math.round((this.options.padMs / 1000) * SAMPLE_RATE)
    let samples = this.preroll.reduce((total, part) => total + part.length, 0)
    while (samples > keep) {
      const first = this.preroll[0]
      if (!first) break
      const excess = samples - keep
      if (first.length <= excess) {
        this.preroll.shift()
        samples -= first.length
      } else {
        this.preroll[0] = first.subarray(excess)
        samples = keep
      }
    }
  }
}

function sum(parts: Int16Array[]): number {
  return parts.reduce((total, part) => total + part.length, 0)
}

/** Joins runs of consecutive audio events into one. */
function merge(events: GateEvent[]): GateEvent[] {
  const out: GateEvent[] = []
  let run: Int16Array[] = []
  const flushRun = (): void => {
    if (run.length === 0) return
    const total = run.reduce((sum, part) => sum + part.length, 0)
    const pcm = new Int16Array(total)
    let offset = 0
    for (const part of run) {
      pcm.set(part, offset)
      offset += part.length
    }
    out.push({ type: 'audio', pcm })
    run = []
  }
  for (const event of events) {
    if (event.type === 'audio') {
      if (event.pcm.length > 0) run.push(event.pcm)
    } else {
      flushRun()
      out.push(event)
    }
  }
  flushRun()
  return out
}

export interface PauseSplitterOptions {
  /** Only split a turn once it is at least this long. */
  splitAfterMs: number
  /** How much quiet counts as a pause to split at. */
  quietMs: number
  /** Split here even without a pause. */
  maxTurnMs: number
}

const SPLITTER_DEFAULTS: PauseSplitterOptions = { splitAfterMs: 15_000, quietMs: 400, maxTurnMs: 90_000 }

/**
 * For a long dictation sent as one stream: says when the audio so far has reached a pause after
 * enough speech that committing it now lets its transcript come back while the user keeps
 * talking. All audio is sent; only the commit points are chosen here.
 */
export class PauseSplitter {
  private readonly options: PauseSplitterOptions
  private partial: Int16Array = new Int16Array(0)
  private turnSamples = 0
  private quietFrames = 0

  constructor(options: Partial<PauseSplitterOptions> = {}) {
    this.options = { ...SPLITTER_DEFAULTS, ...options }
  }

  /** Feeds audio; true when the stream should be committed right after this audio. */
  push(pcm: Int16Array): boolean {
    let buffer = pcm
    if (this.partial.length > 0) {
      buffer = new Int16Array(this.partial.length + pcm.length)
      buffer.set(this.partial)
      buffer.set(pcm, this.partial.length)
    }
    let offset = 0
    let split = false
    for (; offset + FRAME_SAMPLES <= buffer.length; offset += FRAME_SAMPLES) {
      const quiet = rms(buffer, offset, offset + FRAME_SAMPLES) < PAUSE_LEVEL
      this.quietFrames = quiet ? this.quietFrames + 1 : 0
      this.turnSamples += FRAME_SAMPLES
      const length = toMs(this.turnSamples)
      if (
        (length >= this.options.splitAfterMs && this.quietFrames >= framesFor(this.options.quietMs)) ||
        length >= this.options.maxTurnMs
      ) {
        split = true
      }
    }
    this.partial = buffer.slice(offset)
    if (split) {
      this.turnSamples = this.partial.length
      this.quietFrames = 0
    }
    return split
  }
}
