import { TRANSLATION_LANGUAGES } from '@undertone/core/defaults'
import { CHANNEL_LABEL, LiveTranslator, speakerName, TRANSLATION_FAILURES_BEFORE_PAUSE, type SegmentTranslation } from '@undertone/core/meetings'
import type { LanguageModel } from '@undertone/core/providers'
import type { MeetingSegment, MeetingSpeaker } from '@undertone/core/types'
import type { MeetingStore } from '../db/meetings'

// Live translation while the Notetaker records: finished lines go to the user's cleanup model in
// small batches (`LiveTranslator` in the core) and the results are stored on the segments. The
// desktop app's MeetingTranslation (apps/desktop/src/main/meetings/translator.ts) is the model.

export interface MeetingTranslationDeps {
  store: Pick<MeetingStore, 'setSegmentTranslation'>
  /** The user's cleanup model, which also translates; `null` when it is switched off. */
  languageModel(): LanguageModel | null
  vocabulary(): string[]
  /** A line's translation was stored. */
  onTranslated(meetingId: string, translation: SegmentTranslation): void
  /** Translation paused itself after repeated failures; picking a language again resumes it. */
  onPaused?(meetingId: string, message: string): void
  /** How long to collect lines before a call; the default suits a live meeting. */
  windowMs?: number
}

/** A call for a few lines should be quick; a slow one is retried once and then given up on. */
const CALL_TIMEOUT_MS = 10_000
/** How long stopping a meeting waits for the last translations; lines still under way are then marked unavailable. */
export const FINISH_TIMEOUT_MS = 20_000

export function isTranslationLanguage(code: string): boolean {
  return TRANSLATION_LANGUAGES.some((known) => known.code === code)
}

/**
 * Who said a line, for the translation prompt: a voice's name once speakers are told apart, else
 * nobody in particular (one microphone hears the whole room, so never "Me").
 */
function roomSpeaker(segment: MeetingSegment, speakers?: readonly MeetingSpeaker[]): string {
  const named = speakerName(segment, speakers)
  return named === CHANNEL_LABEL[segment.speaker] ? 'Someone in the room' : named
}

export class MeetingTranslation {
  private current: { meetingId: string; translator: LiveTranslator } | null = null
  /** Results being stored, so finishing waits until they are in the database. */
  private writes: Promise<void> = Promise.resolve()

  constructor(private readonly deps: MeetingTranslationDeps) {}

  /** The language lines of `meetingId` are being translated into, or `null`. */
  language(meetingId: string): string | null {
    return this.current?.meetingId === meetingId ? this.current.translator.targetLanguage : null
  }

  /** Turns translation on, changes its language, resumes it after a pause, or (with `null`) turns it off. */
  setLanguage(meetingId: string, language: string | null): void {
    if (language !== null) {
      if (!isTranslationLanguage(language)) throw new Error(`Unknown language: ${language}`)
      if (!this.deps.languageModel()) throw new Error('Translation uses the cleanup model. Turn it on in Settings to translate meetings.')
    }
    this.translatorFor(meetingId).setLanguage(language)
  }

  /** A finished line. Lines said before translation was turned on still serve as context. */
  segment(meetingId: string, segment: MeetingSegment, speakers?: readonly MeetingSpeaker[]): void {
    this.translatorFor(meetingId).add({ id: segment.id, speaker: roomSpeaker(segment, speakers), text: segment.text })
  }

  /** Translates what is still waiting, waits a while for the results, then stops. */
  async finish(meetingId: string): Promise<void> {
    const current = this.current
    if (current?.meetingId !== meetingId) return
    await current.translator.finish(FINISH_TIMEOUT_MS)
    if (this.current === current) this.current = null
    await this.writes
  }

  /** Drops the meeting's translator without waiting (a meeting that failed to start). */
  cancel(meetingId: string): void {
    if (this.current?.meetingId !== meetingId) return
    this.current.translator.close()
    this.current = null
  }

  /**
   * Translates finished lines after the meeting, e.g. the separated lines that replaced
   * translated live ones. Resolves once every line has a stored result, or after a while.
   */
  async translateLines(meetingId: string, language: string, segments: readonly MeetingSegment[], speakers?: readonly MeetingSpeaker[]): Promise<void> {
    if (segments.length === 0 || !this.deps.languageModel()) return
    const translator = this.makeTranslator(meetingId, 0)
    try {
      translator.setLanguage(language)
      for (const segment of segments) translator.add({ id: segment.id, speaker: roomSpeaker(segment, speakers), text: segment.text })
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([translator.flush(), new Promise<void>((resolve) => (timer = setTimeout(resolve, FINISH_TIMEOUT_MS * 3)))])
      clearTimeout(timer)
    } finally {
      translator.close()
    }
    await this.writes
  }

  private translatorFor(meetingId: string): LiveTranslator {
    if (this.current?.meetingId === meetingId) return this.current.translator
    this.current?.translator.close()
    const translator = this.makeTranslator(meetingId, this.deps.windowMs)
    this.current = { meetingId, translator }
    return translator
  }

  private makeTranslator(meetingId: string, windowMs: number | undefined): LiveTranslator {
    return new LiveTranslator({
      windowMs,
      glossary: () => this.deps.vocabulary(),
      onPause: (message) =>
        this.deps.onPaused?.(
          meetingId,
          `Translation paused after ${TRANSLATION_FAILURES_BEFORE_PAUSE} failed attempts in a row (${clip(message)}). New lines are shown as said.`,
        ),
      complete: (prompt, signal) => {
        const model = this.deps.languageModel()
        if (!model) return Promise.reject(new Error('The cleanup model is switched off'))
        return model.complete(prompt, { signal, effort: 'low', timeoutMs: CALL_TIMEOUT_MS })
      },
      onResult: (result) => {
        this.writes = this.writes.then(async () => {
          const stored = await this.deps.store.setSegmentTranslation(result.segmentId, result).catch(() => false)
          try {
            if (stored) this.deps.onTranslated(meetingId, result)
          } catch {
            // Only the live view's update; the line is stored.
          }
        })
      },
    })
  }
}

/** A model's error can run long; the meeting view shows the gist. */
const clip = (message: string): string => (message.length > 160 ? `${message.slice(0, 159).trimEnd()}…` : message)
