import { buildTranslationPrompt, parseTranslationReply, relevantGlossary, type Prompt, type TranslatedLine } from '../prompts'
import type { MeetingSegment } from '../types'

// Live translation of a meeting transcript. Finished lines are collected for a moment and sent to
// the text model, one speaker's lines per call, with the lines just before them for context;
// results come back in the order the lines were said, whatever order the model calls finish in.

/** A finished transcript line to translate. */
export interface TranslatorSegment {
  /** The stored segment's id; results are reported against it. */
  id: number
  /** Who said it, as the transcript shows it. */
  speaker: string
  text: string
}

/** What to store on a segment once its translation is settled (see `translationStatus`). */
export interface SegmentTranslation {
  segmentId: number
  /** The translated text; `null` when the line was already in the target language or failed. */
  translation: string | null
  translationLanguage: string
  /** Equal to `translationLanguage` when the line needed no translation; `null` when it failed. */
  sourceLanguage: string | null
}

export type TranslationStatus = 'none' | 'translated' | 'same' | 'unavailable'

/** How a stored segment's translation turned out. */
export function translationStatus(
  segment: Pick<MeetingSegment, 'translation' | 'translationLanguage' | 'sourceLanguage'>,
): TranslationStatus {
  if (!segment.translationLanguage) return 'none'
  if (segment.translation) return 'translated'
  if (segment.sourceLanguage && segment.sourceLanguage === segment.translationLanguage) return 'same'
  return 'unavailable'
}

/**
 * Which lines a live meeting view shows as "Translating…". A line is added when it is saved while
 * translation is on, and leaves when its result arrives; every line leaves at once when translation
 * stops (turned off, paused, or the recording ended), as lines still waiting then get no result.
 */
export function awaitingTranslation(
  current: ReadonlySet<number>,
  event:
    | { type: 'segment'; segment: Pick<MeetingSegment, 'id' | 'text'>; translating: boolean }
    | { type: 'translated'; segmentId: number }
    | { type: 'stopped' },
): ReadonlySet<number> {
  switch (event.type) {
    case 'segment':
      // Blank lines are never sent, so they would wait for ever.
      return event.translating && event.segment.text.trim() ? new Set(current).add(event.segment.id) : current
    case 'translated': {
      if (!current.has(event.segmentId)) return current
      const next = new Set(current)
      next.delete(event.segmentId)
      return next
    }
    case 'stopped':
      return current.size === 0 ? current : new Set()
  }
}

export interface LiveTranslatorOptions {
  /** Runs one prompt on the text model and returns its reply. */
  complete(prompt: Prompt, signal: AbortSignal): Promise<string>
  /** Called once per line, in the order lines were added. */
  onResult(result: SegmentTranslation): void
  /**
   * Translation paused itself after `failuresBeforePause` calls in a row failed outright; `message`
   * is the last failure. It stays paused, translating nothing new, until `setLanguage` is called.
   */
  onPause?(message: string): void
  /** Dictionary terms to keep as written; read for every call, and only those the lines mention are sent. */
  glossary?(): string[]
  /** How long after the latest finished line to wait for another before sending. */
  windowMs?: number
  /** The longest a line waits for others before it is sent anyway. */
  maxWaitMs?: number
  /** How many earlier lines go along as context. */
  contextSize?: number
  /** A batch this large is sent without waiting for the window to close. */
  maxBatch?: number
  /** How many failed calls in a row pause translation. */
  failuresBeforePause?: number
}

export const TRANSLATION_WINDOW_MS = 1_500
export const TRANSLATION_MAX_WAIT_MS = 4_000
export const TRANSLATION_CONTEXT_LINES = 3
export const TRANSLATION_FAILURES_BEFORE_PAUSE = 3
const MAX_BATCH = 8
/** One retry for lines a call failed on or left out; after that they are marked unavailable. */
const ATTEMPTS = 2

interface PendingLine {
  segment: TranslatorSegment
  /** The lines said just before it, for context. */
  before: TranslatorSegment[]
}

/** Lines sent together; reported once every earlier batch has been. */
interface Batch {
  lines: TranslatorSegment[]
  language: string
  /** Set once every call for the batch has settled. */
  results: SegmentTranslation[] | null
}

/** How one model call (one speaker's lines) went. */
interface CallOutcome {
  results: SegmentTranslation[]
  /** Why not a single line came back; `null` when at least one did. */
  failure: string | null
}

/**
 * Translates a meeting's finished lines as they arrive. Platform-free: the caller supplies the
 * model call and stores the results.
 *
 * Lines are collected until the meeting has been quiet for `windowMs` (at most `maxWaitMs` after
 * the first, or `maxBatch` lines), then sent with the lines just before them for context. Each
 * speaker's lines go in a call of their own, so a reply can only ever put words on lines of the
 * person who said them; replies are also checked against the start of each line.
 */
export class LiveTranslator {
  private language: string | null = null
  private paused = false
  private failures = 0
  private pending: PendingLine[] = []
  private firstPendingAt = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The latest lines, translated or not, for context. */
  private recent: TranslatorSegment[] = []
  /** Batches sent and not yet reported, oldest first. */
  private queue: Batch[] = []
  private idleWaiters: (() => void)[] = []
  private readonly abort = new AbortController()
  private closed = false
  private readonly windowMs: number
  private readonly maxWaitMs: number
  private readonly contextSize: number
  private readonly maxBatch: number
  private readonly failuresBeforePause: number

  constructor(private readonly options: LiveTranslatorOptions) {
    this.windowMs = options.windowMs ?? TRANSLATION_WINDOW_MS
    this.maxWaitMs = Math.max(this.windowMs, options.maxWaitMs ?? TRANSLATION_MAX_WAIT_MS)
    this.contextSize = options.contextSize ?? TRANSLATION_CONTEXT_LINES
    this.maxBatch = Math.max(1, options.maxBatch ?? MAX_BATCH)
    this.failuresBeforePause = Math.max(1, options.failuresBeforePause ?? TRANSLATION_FAILURES_BEFORE_PAUSE)
  }

  /** The language lines are being translated into, or `null` when translation is off. */
  get targetLanguage(): string | null {
    return this.language
  }

  /** Whether translation paused itself after repeated failures (see `onPause`). */
  get isPaused(): boolean {
    return this.paused
  }

  /**
   * Turns translation on, changes its language, or (with `null`) turns it off; also resumes it
   * after a pause, even in the same language. Lines already sent keep the language they were sent
   * with; lines still waiting go out in the new language, or, when turned off, are left
   * untranslated.
   */
  setLanguage(language: string | null): void {
    const next = language?.trim().toLowerCase() || null
    if (this.closed || (next === this.language && !this.paused)) return
    this.language = next
    this.paused = false
    this.failures = 0
    if (!next) this.dropPending()
  }

  /** A finished line. Translated if translation is on; remembered as context either way. */
  add(segment: TranslatorSegment): void {
    if (this.closed) return
    const before = this.contextSize > 0 ? this.recent.slice(-this.contextSize) : []
    this.recent = this.contextSize > 0 ? [...before, segment] : []
    if (!this.language || this.paused || !segment.text.trim()) return
    const now = Date.now()
    if (this.pending.length === 0) this.firstPendingAt = now
    this.pending.push({ segment, before })
    this.clearTimer()
    if (this.pending.length >= this.maxBatch) return this.send()
    const wait = Math.max(0, Math.min(this.windowMs, this.firstPendingAt + this.maxWaitMs - now))
    this.timer = setTimeout(() => this.send(), wait)
  }

  /** Sends waiting lines now and resolves once every result has been reported. Never rejects. */
  flush(): Promise<void> {
    this.send()
    return this.whenIdle()
  }

  /**
   * The meeting ended: sends waiting lines and waits up to `timeoutMs` for every result. Whatever
   * is not back by then is still reported, as unavailable, so no line is left without a result;
   * then the translator closes. Never rejects.
   */
  async finish(timeoutMs: number): Promise<void> {
    if (this.closed) return
    this.send()
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([this.whenIdle(), new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))])
    clearTimeout(timer)
    if (this.closed) return
    const left = this.queue
    this.queue = []
    for (const batch of left) this.report(batch.results ?? batch.lines.map((segment) => unavailable(segment.id, batch.language)))
    this.close()
  }

  /** Stops for good: waiting lines are dropped, calls under way are aborted and report nothing. */
  close(): void {
    this.closed = true
    this.dropPending()
    this.queue = []
    this.abort.abort()
    this.settleIdle()
  }

  private whenIdle(): Promise<void> {
    if (this.queue.length === 0) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  private settleIdle(): void {
    const waiters = this.idleWaiters
    this.idleWaiters = []
    for (const resolve of waiters) resolve()
  }

  private dropPending(): void {
    this.clearTimer()
    this.pending = []
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private send(): void {
    this.clearTimer()
    const pending = this.pending
    const language = this.language
    this.pending = []
    if (pending.length === 0 || !language || this.paused || this.closed) return
    // One call per speaker. Calls run side by side; batches are reported one after another.
    const bySpeaker = new Map<string, PendingLine[]>()
    for (const line of pending) {
      const group = bySpeaker.get(line.segment.speaker)
      if (group) group.push(line)
      else bySpeaker.set(line.segment.speaker, [line])
    }
    const batch: Batch = { lines: pending.map((line) => line.segment), language, results: null }
    this.queue.push(batch)
    const calls = [...bySpeaker.values()].map((group) =>
      this.translate(
        group.map((line) => line.segment),
        group[0]!.before,
        language,
      ),
    )
    void Promise.all(calls).then((outcomes) => {
      const byId = new Map(outcomes.flatMap((outcome) => outcome.results).map((result) => [result.segmentId, result]))
      batch.results = batch.lines.map((segment) => byId.get(segment.id) ?? unavailable(segment.id, language))
      if (!this.closed) this.countFailures(outcomes, language)
      this.drain()
    })
  }

  /** Reports every batch at the front of the queue that has its results. */
  private drain(): void {
    while (this.queue[0]?.results) this.report(this.queue.shift()!.results!)
    if (this.queue.length === 0) this.settleIdle()
  }

  private report(results: SegmentTranslation[]): void {
    if (this.closed) return
    for (const result of results) {
      try {
        this.options.onResult(result)
      } catch {
        // Storing one line failed; the rest still count.
      }
    }
  }

  /** Retries are per batch; this pauses translation for the meeting when calls keep failing. */
  private countFailures(outcomes: CallOutcome[], language: string): void {
    for (const outcome of outcomes) {
      if (outcome.failure === null) {
        this.failures = 0
        continue
      }
      this.failures++
      if (this.failures >= this.failuresBeforePause && !this.paused && this.language === language) {
        this.paused = true
        this.dropPending()
        try {
          this.options.onPause?.(outcome.failure)
        } catch {
          // Only a notice.
        }
      }
    }
  }

  /** One speaker's lines. Never rejects: lines that could not be translated come back marked unavailable. */
  private async translate(lines: TranslatorSegment[], context: TranslatorSegment[], language: string): Promise<CallOutcome> {
    const done = new Map<number, SegmentTranslation>()
    let remaining = lines
    let failure = 'No translation came back'
    for (let attempt = 0; attempt < ATTEMPTS && remaining.length > 0 && !this.closed; attempt++) {
      // Small ids for the model; mapped back to segment ids below.
      const asked = remaining.map((segment, index) => ({ id: index + 1, speaker: segment.speaker, text: segment.text }))
      try {
        const prompt = buildTranslationPrompt({
          targetLanguage: language,
          lines: asked,
          context: context.map((segment) => ({ speaker: segment.speaker, text: segment.text })),
          glossary: relevantGlossary(this.options.glossary?.() ?? [], [...context, ...remaining].map((segment) => segment.text)),
        })
        const reply = parseTranslationReply(await this.options.complete(prompt, this.abort.signal), asked)
        if (reply.rejected) failure = 'The translation did not match the lines it was for'
        else if (reply.lines.size === 0) failure = "The model's reply could not be read"
        remaining.forEach((segment, index) => {
          const line = reply.lines.get(index + 1)
          if (line) done.set(segment.id, settle(segment, line, language))
        })
      } catch (error) {
        failure = error instanceof Error && error.message ? error.message : String(error)
      }
      remaining = remaining.filter((segment) => !done.has(segment.id))
    }
    return {
      results: lines.map((segment) => done.get(segment.id) ?? unavailable(segment.id, language)),
      failure: done.size === 0 ? failure : null,
    }
  }
}

const unavailable = (segmentId: number, language: string): SegmentTranslation => ({
  segmentId,
  translation: null,
  translationLanguage: language,
  sourceLanguage: null,
})

function settle(segment: TranslatorSegment, line: TranslatedLine, language: string): SegmentTranslation {
  const same: SegmentTranslation = { segmentId: segment.id, translation: null, translationLanguage: language, sourceLanguage: language }
  const unchanged = normalize(line.text) === normalize(segment.text)
  // Returned as said: kept as it is when the model says it needed no translation.
  if (unchanged && (line.alreadyInTarget || line.sourceLanguage === null || line.sourceLanguage === language)) return same
  // Said in the target language but reworded: the original is what was said, so it stays. A line
  // flagged "already in the target language" whose text changed, in another language, is shown as
  // a translation (with the original a click away) rather than trusted to need none.
  if (line.sourceLanguage === language) return same
  return { segmentId: segment.id, translation: line.text, translationLanguage: language, sourceLanguage: line.sourceLanguage }
}

const normalize = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase()
