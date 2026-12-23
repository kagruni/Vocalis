/** A Node `process.platform` value, spelled out so renderer code needs no Node typings. */
export type Platform =
  | 'aix'
  | 'android'
  | 'darwin'
  | 'freebsd'
  | 'haiku'
  | 'linux'
  | 'openbsd'
  | 'sunos'
  | 'win32'
  | 'cygwin'
  | 'netbsd'

/** A physical key, named by its DOM `KeyboardEvent.code` (plus `Fn`, which the DOM never reports). */
export type KeyCode = string

/** Which release feed the desktop app follows. */
export type UpdateChannel = 'stable' | 'beta'

/** A chord: every key must be held at once. An empty chord is unbound. */
export type Shortcut = KeyCode[]

export type ShortcutAction =
  | 'pushToTalk'
  | 'handsFree'
  | 'commandMode'
  | 'pasteLast'
  | 'cancel'
  | 'polish'
  | 'lens'
  | 'meetingRecorder'
  /** Opens the copied-link picker. Registered as a system shortcut, so its key is not typed. */
  | 'fetchLinks'

export type ShortcutSettings = Record<ShortcutAction, Shortcut>

/**
 * What the pill is busy with: speech that is typed, a spoken instruction for the selected text,
 * a rewrite of existing text, or a spoken question about what is on screen.
 */
export type DictationMode = 'dictation' | 'command' | 'polish' | 'lens'

export type DictationPhase = 'idle' | 'initializing' | 'listening' | 'processing' | 'error'

export interface DictationState {
  phase: DictationPhase
  mode: DictationMode
  /** Hands-free: recording continues after the keys are released. */
  locked: boolean
  /** Epoch ms at which audio started flowing, while listening. */
  startedAt: number | null
  /** Short note for the pill: an error, or a hint after a dictation that produced nothing. */
  message: string | null
}

export type AppCategory = 'personal' | 'work' | 'email' | 'other'

export type StyleId = 'formal' | 'casual' | 'veryCasual' | 'excited'

/**
 * How freely cleanup may change what was said: `verbatim` only punctuates, `light` also drops
 * filler, `medium` tidies sentences, `heavy` may restructure them.
 */
export type EditingStrength = 'verbatim' | 'light' | 'medium' | 'heavy'

/** Whether text is being dictated, or written by command mode and polish. */
export type WritingMode = 'dictation' | 'writing'

/**
 * Where a standing instruction applies. Every field that is set must match; an empty scope
 * applies everywhere.
 */
export interface PreferenceScope {
  category?: AppCategory
  /** An app's name or bundle id, matched case-insensitively. */
  app?: string
  /** An ISO 639-1 code. */
  language?: string
  mode?: WritingMode
}

export type TranscriptionProvider = 'openai' | 'groq' | 'xai' | 'mistral' | 'elevenlabs' | 'soniox' | 'custom'

/** `auto` streams audio while you speak when the service supports it; `off` never does. */
export type StreamingMode = 'auto' | 'off'

/** How long a live transcription model waits for more audio before committing to words. */
export type StreamingDelay = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

/** Which transcription produced a dictation: the live stream, or the recording sent as a file. */
export type TranscriptionPath = 'stream' | 'file'

/** Providers that can serve cleanup/chat requests. `openai-compatible` is for custom endpoints. */
export type CleanupProvider = 'anthropic' | 'openai' | 'groq' | 'xai' | 'mistral' | 'openai-compatible'

export interface Settings {
  onboardingCompleted: boolean
  shortcuts: ShortcutSettings
  /** Double-tapping the push-to-talk chord locks recording on. */
  doubleTapHandsFree: boolean
  audio: {
    /** `null` follows the system default input. */
    deviceId: string | null
    sounds: boolean
    /** Mutes the computer's sound output while recording, except during calls (macOS). */
    muteWhileDictating: boolean
  }
  /**
   * The single language transcription expects: `auto`, or an ISO 639-1 code. Derived from
   * `languages` (see `effectiveLanguage`): the one picked, or `auto` for none or several.
   */
  language: string
  /**
   * The languages the user dictates in (ISO 639-1 codes), in the order picked. Empty means
   * detect automatically. Whoever changes it writes `language` in the same update.
   */
  languages: string[]
  transcription: {
    provider: TranscriptionProvider
    baseUrl: string
    model: string
    /**
     * Set when the app moved this install off a model that is being shut down: the model it
     * replaced. The app explains the change once, then clears it.
     */
    migratedFrom?: string | null
    /**
     * Set once the check for retiring models has run on this install, so a model the user
     * deliberately picks afterwards is left alone.
     */
    retirementChecked?: boolean
    /**
     * Send audio to the service while you speak, so the transcript is ready moments after you
     * stop, and meeting transcripts appear live. Missing means `auto`.
     */
    streaming?: StreamingMode
    /** The model used for streaming. Missing means the default live model. */
    liveModel?: string
    /** Latency against accuracy for the live model. Missing means the default. */
    delay?: StreamingDelay
  }
  cleanup: {
    /** Clean up dictations. On the phone, which has one switch, it covers everything the model does. */
    enabled: boolean
    /**
     * Let the model work on meetings: notes, translation, speaker names and questions. Missing
     * means the same as `enabled`.
     */
    meetings?: boolean
    provider: CleanupProvider
    model: string
    /** Used by a custom `openai-compatible` cleanup provider. */
    baseUrl: string
  }
  styles: Record<AppCategory, StyleId>
  /** Standing instructions the cleanup follows, e.g. "never use exclamation marks". */
  preferences: WritingPreference[]
  /** How freely cleanup may change what was said. */
  editingStrength: EditingStrength
  /** The user's own writing voice, learned from samples. */
  voice: {
    /** A short description of how the user writes; empty until built or typed. */
    profile: string
    /** Fold the profile into every dictation's cleanup (no extra model call). */
    applyToDictation: boolean
  }
  /**
   * macOS only: read your own recent messages in Messages and WhatsApp and match their
   * formality for that dictation. Reads message text from the screen, so it is off by default.
   */
  styleDetection: boolean
  /** An ISO 639-1 code to always write in, whatever language was spoken; `null` keeps the spoken language. */
  translateTo: string | null
  paste: {
    restoreClipboard: boolean
    trailingSpace: boolean
    /** Add a final full stop to ordinary dictations. */
    addFinalPeriod: boolean
  }
  pill: {
    showWhenIdle: boolean
  }
  history: {
    enabled: boolean
    /** `null` keeps entries forever. */
    retentionDays: number | null
  }
  launchAtLogin: boolean
  /** How the desktop app keeps itself up to date (macOS builds only). */
  updates: {
    /**
     * Restart into a downloaded update on its own once nothing is being recorded and the computer
     * has been idle for a while. With this off, the update still installs when the app quits.
     */
    autoInstall: boolean
    /** `beta` receives each release before it is promoted to everyone on `stable`. */
    channel: UpdateChannel
  }
  polish: {
    /** The first prompt runs on the polish shortcut; any prompt may also have a shortcut of its own. */
    prompts: PolishPrompt[]
  }
  meetings: {
    /**
     * Where the other participants' audio comes from: `loopback` records what the computer
     * plays, `device` records a chosen input (e.g. a virtual audio cable), `off` records the
     * microphone only.
     */
    systemAudio: 'loopback' | 'device' | 'off'
    systemDeviceId: string | null
    /** How long recorded meeting audio is kept on this computer. */
    audioRetentionDays: AudioRetention
    /** The offer to import from Granola, shown when it is installed, was dismissed or used. */
    granolaOfferDismissed: boolean
  }
  calendar: {
    /** Private iCalendar (.ics) feed URLs. */
    feeds: string[]
    /**
     * Offer to take notes when an event with a call link is starting. The offer uses the same
     * card as call detection, and is set alongside it in Settings.
     */
    nudges: boolean
  }
  /** Noticing calls in call apps and browsers, and offering, starting and ending notes for them. */
  calls: CallSettings
  /** Telling the other participants apart after a meeting, and naming them. */
  speakers: SpeakerSettings
  /** The history of web links copied to the clipboard. */
  links: {
    /** Watch the clipboard for copied links. */
    enabled: boolean
    /** Fetch each link's page (from the link's own site) to read its title. */
    lookupTitles: boolean
    /** Ask the cleanup model for a short label when no title is found. Sends the link to that service. */
    modelLabels: boolean
  }
}

export interface CallSettings {
  /** Watch which apps use the microphone, and offer to take notes when a call starts. */
  detect: boolean
  /** Take notes for every detected call without asking. */
  autoStart: boolean
  /** When the signs that a call ended are mixed, ask the cleanup model. Sends it the last minute of transcript. */
  smartStop: boolean
  /** Call apps (by id) and browser services (`web:meet`, `web:zoom`…) never to offer notes for. */
  ignoredApps: string[]
  /** Cards that went unanswered or were declined. */
  ignoredOffers: number
  /** Cards answered with "Take notes". */
  acceptedOffers: number
  /** The one-time offer to switch auto-start on has been shown. */
  autoStartOffered: boolean
  /** Detection switched itself off after too many ignored cards; cleared when switched back on. */
  switchedOff: boolean
}

/** Which service separates the other side of a meeting into voices. Only OpenAI's exists (decision D5). */
export type SpeakerSeparationMethod = 'openai' | 'off'

export interface SpeakerSettings {
  /**
   * Separate the other participants' voices once a meeting ends. `openai` sends that channel's
   * recorded audio to OpenAI's speaker-labelling model, with the speech-to-text key.
   */
  separate: SpeakerSeparationMethod
  /** Ask the cleanup model to suggest names from what was said and the invite. Sends it the transcript. */
  suggestNames: boolean
  /**
   * Keep a short voice clip of people you name, so they are recognised in later meetings. Clips
   * stay on this computer, and are only ever sent to the separation service as references.
   */
  rememberVoices: boolean
}

/** Days to keep meeting audio, `forever`, or `off` to save none at all. */
export type AudioRetention = number | 'forever' | 'off'

export interface WritingPreference {
  id: string
  text: string
  /** Where it applies; `{}` is everywhere. */
  scope: PreferenceScope
  /** Epoch ms; set on rules saved by voice. */
  createdAt?: number
}

export interface PolishPrompt {
  id: string
  name: string
  instruction: string
  shortcut: Shortcut
  /** Set on the app's own prompts that can be hidden but not deleted. */
  builtin?: 'voice'
  /** Hidden prompts keep their settings but get no shortcut and are not listed. */
  hidden?: boolean
}

/** A piece of the user's own writing: `voice` feeds the voice profile, a polish prompt id is an example for that prompt. */
export interface WritingSample {
  id: string
  scope: string
  text: string
  wordCount: number
  createdAt: number
}

export type DeepPartial<T> = T extends unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T

/**
 * The two keys the app asks for: speech-to-text and cleanup. Mobile saves them under these ids;
 * desktop saves one speech-to-text key per provider (`TranscriptionSecretId`) and only reads
 * `transcription` once, to move it there.
 */
export type SecretId = 'transcription' | 'cleanup'

/** Desktop cleanup key for a selected provider. Mobile continues to use the legacy `cleanup` id. */
export type CleanupSecretId = `cleanup:${CleanupProvider}`

/** Desktop's speech-to-text key for one provider, e.g. `transcription:groq`. */
export type TranscriptionSecretId = `transcription:${TranscriptionProvider}`

/** Every id a key can be saved under. */
export type StoredSecretId = SecretId | TranscriptionSecretId | CleanupSecretId

export type SecretSource = 'stored' | 'environment' | 'reused' | 'none'

/** Where each key comes from; `transcription` is the current provider's. */
export type SecretStatus = Record<SecretId, SecretSource>

/**
 * `shown` is an answer displayed in its own window rather than typed anywhere. `failed` is a
 * recording that could not be transcribed and is kept (see `audioPath`) to be tried again;
 * `retried` is one that was transcribed later, which is never typed anywhere by itself.
 */
export type HistoryStatus = 'pasted' | 'copied' | 'shown' | 'error' | 'failed' | 'retried'

export interface HistoryEntry {
  id: string
  createdAt: number
  mode: DictationMode
  /** What the speech model heard. */
  rawText: string
  /** What was delivered to the app. */
  text: string
  app: string | null
  bundleId: string | null
  durationMs: number
  wordCount: number
  language: string | null
  status: HistoryStatus
  /** Set when the cleanup step failed and the raw transcript was delivered instead. */
  warning: string | null
  /** The style read from the conversation for this one dictation, when style detection chose one. */
  detectedStyle?: StyleId | null
  /** Whether the live stream or the recorded file produced the transcript; missing for older entries. */
  transcribedBy?: TranscriptionPath | null
  /**
   * Where the recording of a `failed` entry is kept, relative to the app's data folder, so it
   * can be transcribed again. Cleared once it has been; missing where audio is not kept this way.
   */
  audioPath?: string | null
}

export interface DictionaryEntry {
  id: string
  /** A word to recognise, or the misheard form when `replaceWith` is set. */
  phrase: string
  /** When set, `phrase` is rewritten to this wherever it is heard. */
  replaceWith: string | null
  createdAt: number
}

export interface Snippet {
  id: string
  /** Spoken cue, e.g. "my address". */
  trigger: string
  expansion: string
  createdAt: number
}

export interface Note {
  id: string
  title: string
  content: string
  createdAt: number
  updatedAt: number
}

export interface Stats {
  totalWords: number
  totalDictations: number
  totalDurationMs: number
  averageWpm: number
  wordsToday: number
  /** Consecutive days, ending today or yesterday, with at least one dictation. */
  streakDays: number
  topApps: { app: string; words: number }[]
}

export interface AppContext {
  app: string | null
  bundleId: string | null
  /** Text immediately before the cursor, when the platform exposes it. */
  textBeforeCursor: string | null
  /**
   * Text immediately after the cursor, when the platform exposes it (the iOS keyboard does).
   * Optional so hosts that never see it need not mention it.
   */
  textAfterCursor?: string | null
}

export interface ProviderCheck {
  ok: boolean
  detail: string
}

export interface ProviderTestResult {
  transcription: ProviderCheck
  cleanup: ProviderCheck
}

export interface HistoryQuery {
  search?: string
  limit?: number
  offset?: number
}

export type SoundCue = 'start' | 'stop' | 'cancel' | 'error'

// Notetaker

export type MeetingStatus = 'recording' | 'processing' | 'ready' | 'failed'

/** Who is talking: the microphone is `me`, everything the computer plays is `others`. */
export type Speaker = 'me' | 'others'

export interface MeetingSegment {
  id: number
  speaker: Speaker
  /** Offsets from the start of the recording. */
  startMs: number
  endMs: number
  text: string
  /** Who said it, when known beyond the channel: an id from {@link MeetingDetail.speakers}. */
  speakerId?: string | null
  /**
   * Live translation of the line (see `translationStatus` in the meetings module): the translated
   * text, or `null` when the line was already in the target language or could not be translated.
   */
  translation?: string | null
  /** ISO 639-1 code the line was translated into; `null` when it never was. */
  translationLanguage?: string | null
  /** ISO 639-1 code the line was spoken in, as the model judged it; `null` when unknown or failed. */
  sourceLanguage?: string | null
}

/**
 * How telling the other participants apart went for a meeting: `running` while it is under way,
 * `done` when voices were separated, `failed` (it can be retried while the audio is kept), or
 * `unavailable` when it could not be attempted (switched off, no OpenAI key, no audio…).
 */
export type SpeakerStatus = 'running' | 'done' | 'failed' | 'unavailable'

/** Where a speaker's name came from. */
export type SpeakerNameSource = 'user' | 'live' | 'suggested' | 'import' | 'voice'

/** Someone the user has met: from a calendar invite, a name they typed, or an import. */
export interface Person {
  id: string
  name: string
  email: string | null
  createdAt: number
}

/** One voice in one meeting. */
export interface MeetingSpeaker {
  id: string
  meetingId: string
  /** Which recorded channel the voice is on. */
  channel: Speaker
  /** What the speaker is called when no person is linked: "You", "Speaker 2", or an imported name. */
  label: string
  personId: string | null
  nameSource: SpeakerNameSource | null
  createdAt: number
  /** The linked person's name, or else the label. */
  displayName: string
}

/** Where an imported meeting came from. */
export type MeetingImportSource = 'granola' | 'otter' | 'file'

export interface Meeting {
  id: string
  title: string
  startedAt: number
  endedAt: number | null
  status: MeetingStatus
  folderId: string | null
  calendarEventId: string | null
  participants: string[]
  /** What the user typed during the meeting. */
  userNotes: string
  /** Generated notes, as Markdown. */
  summary: string
  error: string | null
  pinned: boolean
  /** Set on meetings that were imported rather than recorded. */
  importSource?: MeetingImportSource | null
  /** How separating the other participants' voices went; absent or `null` when it never ran. */
  speakerStatus?: SpeakerStatus | null
  /** Why it failed or was not possible, fit to show. */
  speakerMessage?: string | null
  /**
   * The speakers' names when the notes were last written, by speaker id. When a name changes
   * after that, the notes can be brought up to date.
   */
  notesNames?: Record<string, string> | null
}

export interface MeetingDetail extends Meeting {
  segments: MeetingSegment[]
  todos: Todo[]
  /** Named voices in the meeting; segments without a `speakerId` are shown by channel. */
  speakers?: MeetingSpeaker[]
}

export interface MeetingPatch {
  title?: string
  userNotes?: string
  summary?: string
  folderId?: string | null
  pinned?: boolean
  participants?: string[]
}

export interface MeetingQuery {
  search?: string
  folderId?: string | null
}

export interface MeetingState {
  status: 'idle' | 'starting' | 'recording' | 'processing'
  meetingId: string | null
  /** Epoch ms at which recording began. */
  startedAt: number | null
  /** Whether the other participants' audio is being captured, not just the microphone. */
  systemAudio: boolean
  /** A problem worth showing, e.g. system audio could not be opened. */
  message: string | null
  /** ISO 639-1 code finished lines are being translated into while recording; `null` or absent when off. */
  translateTo?: string | null
  /**
   * Why live translation paused itself after repeated failures; `null` or absent when it did not.
   * `translateTo` keeps the language, and choosing a language again resumes.
   */
  translationPaused?: string | null
  /** After recording: what is being done before the notes are written. */
  step?: 'transcript' | 'speakers' | 'notes' | null
}

/** A voice clip kept for a person, so they can be recognised in later meetings. */
export interface VoiceClip {
  personId: string
  personName: string
  durationMs: number
  bytes: number
  createdAt: number
  /** The meeting it was taken from, if it still exists. */
  meetingId: string | null
}

export interface Folder {
  id: string
  name: string
  createdAt: number
}

export interface Todo {
  id: string
  text: string
  done: boolean
  meetingId: string | null
  /** Title of the meeting it came from, when listed. */
  meetingTitle: string | null
  owner: string | null
  createdAt: number
  completedAt: number | null
}

export interface ChatMessage {
  id: string
  /** `meeting:<id>` for a single meeting, `all` for questions across every meeting. */
  threadId: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
}

export interface CalendarEvent {
  id: string
  title: string
  startAt: number
  endAt: number
  allDay: boolean
  location: string | null
  /** A video-call link found in the event, if any. */
  meetingUrl: string | null
  attendees: string[]
  /** The attendees with their email addresses, where the invite gives them. */
  people?: { name: string; email: string | null }[]
}

/** A picture of the screen, as sent to a vision-capable model. */
export interface ScreenImage {
  mediaType: 'image/jpeg' | 'image/png'
  base64: string
}

/** What the floating answer window shows. */
export interface Answer {
  question: string
  answer: string
}
