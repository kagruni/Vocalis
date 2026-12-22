import { encodeWav } from '@undertone/core/audio'
import { isGapMarker } from '@undertone/core/meetings'
import { describeError, type Fetch, type LanguageModel } from '@undertone/core/providers'
import {
  applySuggestions,
  buildSpeakerSuggestionPrompt,
  changedNames,
  nameVoices,
  notesNamesOf,
  parseSpeakerSuggestions,
  pcmPieces,
  renameInText,
  separatePcm,
  separatorAvailability,
  translationLanguages,
  type SeparatedSegment,
  type Span,
  type VoiceName,
} from '@undertone/core/speakers'
import type { MeetingSegment, MeetingSpeaker, SpeakerNameSource } from '@undertone/core/types'
import type { MeetingStore } from '../db/meetings'
import type { MeetingAudioFiles } from './audioParts'
import { MeetingTimeline } from './timeline'

// Telling the voices in a phone meeting apart, after it ends. One microphone heard the whole room,
// so its recording (kept on the phone until this is done) goes to OpenAI's speaker-labelling model
// in ten-minute pieces cut at pauses (`separatePcm` in the core); the separated lines replace the
// live ones, and the voices are numbered "Speaker 1", "Speaker 2"… and named where the transcript
// makes it clear. The desktop SpeakerRefiner (apps/desktop/src/main/meetings/speakers/refine.ts) is
// the model. Whatever goes wrong, the live transcript stays and the meeting says why.

export type RefineOutcome = 'done' | 'failed' | 'unavailable' | 'skipped'

/** Where the speaker service is, or why there is none now. */
export type SeparatorChoice = { baseUrl: string; apiKey: string | null; fetch?: Fetch } | { off: true } | { unavailable: string }

export interface RoomSpeakersDeps {
  store: Pick<MeetingStore, 'getMeeting' | 'updateMeeting' | 'listSegments' | 'listSpeakers' | 'replaceRoomTranscript'>
  audio: Pick<MeetingAudioFiles, 'manifest' | 'recordedMs' | 'readSpan'>
  separator(): SeparatorChoice
  languageModel(): LanguageModel | null
  /** Separated lines that replaced translated ones are translated again, into the same language. */
  translate?(meetingId: string, language: string, segments: MeetingSegment[], speakers: MeetingSpeaker[]): Promise<void>
  onChanged?(meetingId: string): void
}

const SUGGEST_TIMEOUT_MS = 60_000

/**
 * The separation setting as the phone reads it: `null` (never chosen) means on when the speech
 * service is OpenAI, whose key the speaker model uses, and off otherwise.
 */
export function separationSetting(setting: boolean | null, openAI: boolean): boolean {
  return setting ?? openAI
}

/**
 * Whether the phone can separate voices now, from the settings: off, past OpenAI's shutdown of
 * the model, not OpenAI, no key, or ready. Same rules as desktop (`separatorAvailability`).
 */
export function phoneSeparator(input: {
  setting: boolean | null
  /** Whether speech-to-text goes to OpenAI's own service (`isOpenAITranscription`). */
  openAI: boolean
  baseUrl: string
  apiKey: string | null
  fetch?: Fetch
  now: number
}): SeparatorChoice {
  const on = separationSetting(input.setting, input.openAI)
  const availability = separatorAvailability({
    method: on ? 'openai' : 'off',
    provider: input.openAI ? 'openai' : 'custom',
    hasKey: !!input.apiKey,
    now: input.now,
  })
  if (availability.ok) return { baseUrl: input.baseUrl, apiKey: input.apiKey, fetch: input.fetch }
  // Never chosen and not possible with this service: say nothing on every meeting.
  if (availability.reason === 'off' || (input.setting === null && availability.reason === 'needsOpenAI')) return { off: true }
  return { unavailable: availability.message.replace('voices stay as Me and Others', 'the transcript stays unlabelled') }
}

export class RoomSpeakers {
  private readonly running = new Map<string, Promise<RefineOutcome>>()
  private readonly controllers = new Map<string, AbortController>()

  constructor(private readonly deps: RoomSpeakersDeps) {}

  isRunning(meetingId: string): boolean {
    return this.running.has(meetingId)
  }

  /** Whether separating can be attempted for a meeting right now. */
  available(): boolean {
    const choice = this.deps.separator()
    return !('off' in choice) && !('unavailable' in choice)
  }

  /** Separates and names the voices of a finished meeting. One run per meeting at a time; never rejects. */
  refine(meetingId: string): Promise<RefineOutcome> {
    const current = this.running.get(meetingId)
    if (current) return current
    const controller = new AbortController()
    this.controllers.set(meetingId, controller)
    const run = this.run(meetingId, controller.signal)
      .catch((): RefineOutcome => 'failed')
      .finally(() => {
        this.running.delete(meetingId)
        this.controllers.delete(meetingId)
      })
    this.running.set(meetingId, run)
    return run
  }

  /** Stops a run, e.g. because its meeting was deleted. */
  cancel(meetingId: string): void {
    this.controllers.get(meetingId)?.abort(new Error('cancelled'))
  }

  private async run(meetingId: string, signal: AbortSignal): Promise<RefineOutcome> {
    const { store, audio } = this.deps
    const meeting = await store.getMeeting(meetingId)
    if (!meeting || meeting.importSource) return 'skipped'
    const set = async (status: 'running' | 'done' | 'failed' | 'unavailable', message: string | null): Promise<void> => {
      // The meeting may have been deleted meanwhile.
      if (!(await store.getMeeting(meetingId))) return
      await store.updateMeeting(meetingId, { speakerStatus: status, speakerMessage: message })
      this.deps.onChanged?.(meetingId)
    }
    const spoken = (await store.listSegments(meetingId)).filter((segment) => !isGapMarker(segment.text))
    if (spoken.length === 0) return 'skipped'

    const choice = this.deps.separator()
    if ('off' in choice) return 'skipped'
    if ('unavailable' in choice) {
      await set('unavailable', choice.unavailable)
      return 'unavailable'
    }
    const recordedMs = await audio.recordedMs(meetingId)
    if (recordedMs <= 0) {
      await set('unavailable', "The meeting's recording is no longer on this phone, so speakers couldn't be told apart.")
      return 'unavailable'
    }
    // Pieces never span a pause, so within each one recorded time and meeting time run together.
    const timeline = new MeetingTimeline((await audio.manifest(meetingId))?.gaps ?? [])
    const pieces: Span[] = pcmPieces(
      recordedMs,
      timeline.all.map((gap) => gap.atMs),
    ).map((piece) => ({ startMs: timeline.toMeetingMs(piece.startMs), endMs: timeline.toMeetingMs(piece.endMs, 'end') }))

    await set('running', null)
    try {
      const result = await separatePcm({
        pieces,
        audio: {
          wav: async (startMs, endMs) => {
            const from = timeline.toRecordedMs(startMs)
            const pcm = await audio.readSpan(meetingId, from, from + Math.max(0, endMs - startMs))
            return pcm.length > 0 ? encodeWav(pcm) : null
          },
        },
        baseUrl: choice.baseUrl,
        apiKey: choice.apiKey,
        fetch: choice.fetch,
        signal,
      })
      signal.throwIfAborted()
      if (result.segments.length === 0) {
        await set('failed', "Speakers couldn't be told apart: no speech was found in the recording.")
        return 'failed'
      }
      let names = nameVoices({ voices: result.voices, segments: result.segments, observations: [] })
      names = await this.suggest(meetingId, names, result.segments, signal)
      signal.throwIfAborted()
      if (!(await store.getMeeting(meetingId))) return 'skipped'

      const before = await store.listSegments(meetingId)
      const added = await store.replaceRoomTranscript(
        meetingId,
        { voices: names.map((voice) => ({ key: voice.key, ...person(voice) })), segments: result.segments, sent: pieces },
        isGapMarker,
      )
      await set('done', null)
      await this.retranslate(meetingId, before, added)
      return 'done'
    } catch (error) {
      await set('failed', signal.aborted ? "Speakers couldn't be told apart: it was stopped." : `Speakers couldn't be told apart: ${describeError(error)}`)
      return 'failed'
    }
  }

  /** Asks the cleanup model to name voices still without a name. Any failure leaves them unnamed. */
  private async suggest(meetingId: string, names: VoiceName[], separated: readonly SeparatedSegment[], signal: AbortSignal): Promise<VoiceName[]> {
    const unnamed = names.filter((voice) => !voice.name && !voice.personId)
    const model = this.deps.languageModel()
    if (unnamed.length === 0 || !model) return names
    const meeting = await this.deps.store.getMeeting(meetingId)
    const labels = new Map(names.map((voice) => [voice.key, voice.name ?? voice.label]))
    const lines = separated.map((line) => ({ speaker: labels.get(line.voice) ?? 'Someone', startMs: line.startMs, text: line.text }))
    const known = names.map((voice) => voice.name).filter((name): name is string => !!name)
    try {
      const reply = await model.complete(
        buildSpeakerSuggestionPrompt({ lines, unnamed: unnamed.map((voice) => voice.label), attendees: meeting?.participants ?? [], known }),
        { effort: 'low', timeoutMs: SUGGEST_TIMEOUT_MS, signal },
      )
      return applySuggestions(names, parseSpeakerSuggestions(reply, unnamed.map((voice) => voice.label)), known)
    } catch {
      return names
    }
  }

  /** Lines replacing translated ones are translated again; a failure leaves them as said. */
  private async retranslate(meetingId: string, before: MeetingSegment[], after: MeetingSegment[]): Promise<void> {
    if (!this.deps.translate || !before.some((segment) => segment.translationLanguage)) return
    const languages = translationLanguages(before, after)
    const groups = new Map<string, MeetingSegment[]>()
    after.forEach((segment, index) => {
      const language = languages[index]
      if (language) groups.set(language, [...(groups.get(language) ?? []), segment])
    })
    const speakers = await this.deps.store.listSpeakers(meetingId)
    for (const [language, segments] of groups) {
      await this.deps.translate(meetingId, language, segments, speakers).catch(() => {})
    }
  }
}

/** A suggestion stays a label until the user confirms it, so a guess never adds anyone to People. */
function person(voice: VoiceName): { label: string; personId: string | null; nameSource: SpeakerNameSource | null } {
  if (voice.personId) return { label: voice.label, personId: voice.personId, nameSource: voice.source }
  if (voice.name && voice.source === 'suggested') return { label: voice.name, personId: null, nameSource: 'suggested' }
  return { label: voice.label, personId: null, nameSource: null }
}

/**
 * Carries renamed speakers into the notes and the meeting's action-item owners, word for word,
 * without asking the model to write them again. Returns false when there was nothing to change.
 */
export async function refreshNotesNames(
  store: Pick<MeetingStore, 'getMeeting' | 'listSpeakers' | 'listTodos' | 'saveTodo' | 'updateMeeting'>,
  meetingId: string,
): Promise<boolean> {
  const meeting = await store.getMeeting(meetingId)
  if (!meeting) throw new Error('That meeting no longer exists')
  const speakers = await store.listSpeakers(meetingId)
  const changes = changedNames(meeting.notesNames ?? null, speakers)
  if (changes.length === 0) return false
  for (const todo of await store.listTodos({ meetingId })) {
    if (!todo.owner) continue
    const owner = renameInText(todo.owner, changes)
    if (owner !== todo.owner) await store.saveTodo({ id: todo.id, text: todo.text, owner })
  }
  await store.updateMeeting(meetingId, { summary: renameInText(meeting.summary, changes), notesNames: notesNamesOf(speakers) })
  return true
}

/**
 * Whether the voices were told apart after the notes were written (separation took longer than
 * the notes waited), so writing them again would put names in.
 */
export function notesMissSpeakers(meeting: { speakerStatus?: string | null; notesNames?: Record<string, string> | null; summary: string }, speakers: readonly MeetingSpeaker[]): boolean {
  if (meeting.speakerStatus !== 'done' || !meeting.summary.trim() || speakers.length === 0) return false
  const written = meeting.notesNames ?? {}
  return speakers.every((speaker) => written[speaker.id] === undefined)
}
