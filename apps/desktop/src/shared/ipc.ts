import type {
  Answer,
  CalendarEvent,
  CleanupSecretId,
  ChatMessage,
  DeepPartial,
  DictationMode,
  DictationState,
  DictionaryEntry,
  HistoryEntry,
  HistoryQuery,
  KeyCode,
  Meeting,
  MeetingDetail,
  MeetingPatch,
  MeetingQuery,
  MeetingSegment,
  MeetingSpeaker,
  Speaker,
  MeetingState,
  Folder,
  Person,
  Note,
  ProviderTestResult,
  SecretStatus,
  Settings,
  Snippet,
  SoundCue,
  Stats,
  Todo,
  TranscriptionSecretId,
  VoiceClip,
  WritingSample,
} from '@undertone/core/types'
import type { CallOffer, CallOfferAction, EndCountdown } from '@undertone/core/calls'
import type { CopiedLink } from '@undertone/core/links'
import type { ImportResult, SegmentTranslation } from '@undertone/core/meetings'
import type {
  AppInfo,
  HistoryRetryResult,
  ImportChoice,
  LinkPickerView,
  LinksStatus,
  ShortcutsStatus,
  McpInfo,
  MeetingAudioInfo,
  MeetingCaptureCommand,
  MeetingCaptureEvent,
  Permissions,
  RecentRule,
  RecorderCommand,
  RecorderEvent,
  SpeakerClip,
  SpeakerTarget,
  UpdateState,
  WindowRect,
} from './types'

/** Request/response calls, renderer → main. */
export interface InvokeChannels {
  'app:info': { args: []; result: AppInfo }
  'settings:get': { args: []; result: Settings }
  'settings:update': { args: [patch: DeepPartial<Settings>]; result: Settings }
  'secrets:status': { args: []; result: SecretStatus }
  /** The selected cleanup provider's override key, or one speech-to-text provider's key. */
  'secrets:set': { args: [id: CleanupSecretId | TranscriptionSecretId, value: string | null]; result: SecretStatus }
  'providers:test': { args: []; result: ProviderTestResult }
  'permissions:get': { args: []; result: Permissions }
  'permissions:requestMicrophone': { args: []; result: Permissions }
  'permissions:requestAccessibility': { args: []; result: Permissions }
  'permissions:openSettings': { args: [pane: 'microphone' | 'accessibility' | 'screen']; result: void }
  'history:list': { args: [query: HistoryQuery]; result: HistoryEntry[] }
  'history:delete': { args: [id: string]; result: void }
  'history:clear': { args: []; result: void }
  'history:stats': { args: []; result: Stats }
  /** Transcribes a failed dictation's kept recording again. */
  'history:retry': { args: [id: string]; result: HistoryRetryResult }
  /** The failed dictations being retried right now. */
  'history:retrying': { args: []; result: string[] }
  'dictionary:list': { args: []; result: DictionaryEntry[] }
  'dictionary:save': { args: [entry: Pick<DictionaryEntry, 'phrase' | 'replaceWith'> & { id?: string }]; result: DictionaryEntry }
  'dictionary:delete': { args: [id: string]; result: void }
  'snippets:list': { args: []; result: Snippet[] }
  'snippets:save': { args: [snippet: Pick<Snippet, 'trigger' | 'expansion'> & { id?: string }]; result: Snippet }
  'snippets:delete': { args: [id: string]; result: void }
  'notes:list': { args: []; result: Note[] }
  'notes:save': { args: [note: Pick<Note, 'title' | 'content'> & { id?: string }]; result: Note }
  'notes:delete': { args: [id: string]; result: void }
  'dictation:state': { args: []; result: DictationState }
  'dictation:start': { args: [mode: DictationMode]; result: void }
  'dictation:stop': { args: []; result: void }
  'dictation:cancel': { args: []; result: void }
  'clipboard:write': { args: [text: string]; result: void }
  'shortcuts:capture': { args: [active: boolean]; result: void }
  'polish:run': { args: [promptId: string | null]; result: void }
  'meetings:state': { args: []; result: MeetingState }
  'meetings:list': { args: [query: MeetingQuery]; result: Meeting[] }
  'meetings:get': { args: [id: string]; result: MeetingDetail | null }
  'meetings:start': { args: [options: { title?: string; calendarEventId?: string }]; result: Meeting }
  'meetings:stop': { args: []; result: void }
  'meetings:update': { args: [id: string, patch: MeetingPatch]; result: Meeting }
  'meetings:delete': { args: [id: string]; result: void }
  'meetings:regenerate': { args: [id: string]; result: void }
  /** The meeting as Markdown, for the clipboard. */
  'meetings:markdown': { args: [id: string]; result: string }
  /** Asks where to save the meeting as a Markdown file. Returns false if the user backed out. */
  'meetings:export': { args: [id: string]; result: boolean }
  /** Asks for a transcript or notes file and turns it into a meeting. Returns null if the user backed out. */
  'meetings:import': { args: []; result: Meeting | null }
  /**
   * Asks for an export and imports it: a Granola CSV, an Otter zip or folder, or one transcript
   * or notes file. Returns null if the user backed out.
   */
  'meetings:importFrom': { args: [choice: ImportChoice]; result: ImportResult | null }
  /** Where Granola was found, while the offer to import from it still stands. */
  'imports:granolaOffer': { args: []; result: { location: string } | null }
  'imports:dismissGranolaOffer': { args: []; result: void }
  /** Shows the Granola app or its data folder in the file manager. */
  'imports:showGranola': { args: []; result: void }
  /** Names a voice in a meeting; an empty name goes back to its original label. */
  'meetings:renameSpeaker': { args: [speakerId: string, name: string]; result: MeetingSpeaker }
  /** Recorded audio kept for a meeting, if any. */
  'meetings:audio': { args: [id: string]; result: MeetingAudioInfo | null }
  'meetings:deleteAudio': { args: [id: string]; result: void }
  /**
   * Translates the meeting being recorded into a language (ISO 639-1) from now on, or stops
   * translating it (`null`). Returns the new recording state.
   */
  'meetings:setTranslation': { args: [meetingId: string, language: string | null]; result: MeetingState }
  /** Says who a voice is for all its lines: a person, a new name, or `null` for its label again. */
  'meetings:nameSpeaker': { args: [speakerId: string, who: { personId: string } | { name: string } | null]; result: MeetingSpeaker }
  /** Accepts a suggested name. */
  'meetings:confirmSpeaker': { args: [speakerId: string]; result: MeetingSpeaker }
  /** "Only this line": gives one line to another voice or person. */
  'meetings:assignSegment': { args: [segmentId: number, who: SpeakerTarget]; result: MeetingSpeaker }
  /** "Same person as…": the first voice's lines go to the second. */
  'meetings:mergeSpeakers': { args: [fromId: string, intoId: string]; result: MeetingSpeaker }
  /** "Split from here": this line and the rest of its run become a new voice. */
  'meetings:splitSpeaker': { args: [segmentId: number]; result: MeetingSpeaker }
  /** A few seconds of a voice to listen to. */
  'meetings:speakerClip': { args: [speakerId: string]; result: SpeakerClip }
  /** Identifies the speakers of a finished meeting again ("Retry"). */
  /** Separates the voices again. Refused while any of the other side's voices has a name the user gave, unless `replaceNames`. */
  'meetings:identifySpeakers': { args: [id: string, options?: { replaceNames?: boolean }]; result: void }
  /** Carries renamed speakers into the notes and action items without rewriting them. */
  'meetings:refreshNames': { args: [id: string]; result: void }
  'people:list': { args: []; result: Person[] }
  /** Voice clips kept so people are recognised in later meetings. */
  'voices:list': { args: []; result: VoiceClip[] }
  /** Keeps a voice clip (a 16-bit mono WAV of 2–10 s) for a person. */
  'voices:save': { args: [personId: string, wav: Uint8Array, meetingId: string | null]; result: VoiceClip }
  'voices:delete': { args: [personId: string]; result: void }
  'folders:list': { args: []; result: Folder[] }
  'folders:save': { args: [folder: { id?: string; name: string }]; result: Folder }
  'folders:delete': { args: [id: string]; result: void }
  'todos:list': { args: []; result: Todo[] }
  'todos:save': { args: [todo: { id?: string; text: string; done?: boolean; meetingId?: string | null }]; result: Todo }
  'todos:delete': { args: [id: string]; result: void }
  'chat:list': { args: [threadId: string]; result: ChatMessage[] }
  /** Stores the question, asks the model, stores and returns its answer. */
  'chat:send': { args: [threadId: string, text: string]; result: ChatMessage }
  'chat:clear': { args: [threadId: string]; result: void }
  'calendar:upcoming': { args: []; result: CalendarEvent[] }
  'calendar:refresh': { args: []; result: { ok: boolean; detail: string } }
  'mcp:info': { args: []; result: McpInfo }
  /** What the answer window should be showing. */
  'answer:get': { args: []; result: Answer | null }
  'answer:close': { args: []; result: void }
  /** What the link picker shows for a search (empty: pinned, recent and frequent links). */
  'links:picker': { args: [search: string]; result: LinkPickerView }
  /** Every copied link for the History page, most recent first. */
  'links:list': { args: [query: { search?: string; limit?: number }]; result: CopiedLink[] }
  /** Puts a link on the clipboard and closes the picker. */
  'links:copy': { args: [url: string]; result: void }
  /** Opens a link in the browser and puts it on the clipboard. */
  'links:open': { args: [url: string]; result: void }
  'links:pin': { args: [url: string, pinned: boolean]; result: void }
  'links:delete': { args: [url: string]; result: void }
  'links:clear': { args: []; result: void }
  'links:showPicker': { args: []; result: void }
  'links:hidePicker': { args: []; result: void }
  'links:status': { args: []; result: LinksStatus }
  'shortcuts:status': { args: []; result: ShortcutsStatus }
  /** Writing samples: the user's own voice, and examples for polish prompts. */
  'samples:list': { args: []; result: WritingSample[] }
  'samples:add': { args: [sample: { scope: string; text: string }]; result: WritingSample }
  'samples:delete': { args: [id: string]; result: void }
  /** Builds the voice profile from the samples with the cleanup model, saves and returns it. */
  'voice:buildProfile': { args: []; result: string }
  /** The rule just saved by voice, while it can be undone. */
  'style:recentRule': { args: []; result: RecentRule | null }
  'style:undoRule': { args: []; result: void }
  /** What the "Meeting detected" card should show. */
  'calls:offer': { args: []; result: CallOffer | null }
  /** A button on the card was pressed. */
  'calls:respond': { args: [offerId: string, action: CallOfferAction]; result: void }
  /** The countdown before notes end by themselves, while it runs. */
  'calls:countdown': { args: []; result: EndCountdown | null }
  /** "Keep recording" on the countdown banner. */
  'calls:keepRecording': { args: []; result: void }
  /** The pill's Dictate button: starts hands-free dictation, or finishes the one running. */
  'pill:dictate': { args: []; result: void }
  /** The pill's Meeting notes button: starts notes for a meeting, or stops the one recording. */
  'pill:meeting': { args: []; result: void }
  'updates:state': { args: []; result: UpdateState }
  /** Checks the feed now; resolves once the check (not a download it starts) is done. */
  'updates:check': { args: []; result: UpdateState }
  /** Restarts into the downloaded update, or as soon as the recording in progress ends. */
  'updates:install': { args: []; result: UpdateState }
}

export type PillEdge = 'bottom' | 'left' | 'right'
export type PillLayout = 'controls' | 'details'

export type PillDrag =
  | { type: 'start'; offset: { x: number; y: number } }
  | { type: 'move' | 'drop'; x: number; y: number }
  | { type: 'cancel' }

/** One-way messages, renderer → main. */
export interface SendChannels {
  'recorder:event': [event: RecorderEvent]
  'meetingCapture:event': [event: MeetingCaptureEvent]
  /** Where the pill's clickable part is, in the pill window; `null` when nothing is clickable. */
  'pill:hitArea': [rect: WindowRect | null]
  /** The controls share one frame, with extra space only for messages and meeting details. */
  'pill:layout': [layout: PillLayout]
  'pill:drag': [gesture: PillDrag]
  /** The pointer moved onto (true) or off the countdown banner. */
  'calls:bannerHover': [hovered: boolean]
}

/** One-way messages, main → renderer. */
export interface EventChannels {
  'settings:changed': [settings: Settings]
  'dictation:stateChanged': [state: DictationState]
  'history:changed': []
  /** Which failed dictations are being retried right now. */
  'history:retrying': [ids: string[]]
  'recorder:command': [command: RecorderCommand]
  'sound:play': [cue: SoundCue]
  /** Raw key events, forwarded only while a shortcut is being recorded in settings. */
  'shortcuts:key': [event: { code: KeyCode; down: boolean }]
  'hub:navigate': [page: string]
  'meetingCapture:command': [command: MeetingCaptureCommand]
  'meetings:stateChanged': [state: MeetingState]
  /** A meeting was created, edited or removed. */
  'meetings:changed': [meetingId: string]
  /** A voice clip was kept or deleted. */
  'voices:changed': []
  /** A new piece of transcript arrived for the meeting being recorded. */
  'meetings:segment': [meetingId: string, segment: MeetingSegment]
  /** Live text of a turn still being transcribed; empty when its final has been saved as a segment. */
  'meetings:partial': [meetingId: string, speaker: Speaker, turnId: string, text: string]
  /** A transcript line's live translation was stored (or marked unavailable). */
  'meetings:translated': [meetingId: string, translation: SegmentTranslation]
  'todos:changed': []
  'calendar:changed': []
  'answer:changed': [answer: Answer]
  /** The copied-link history changed. */
  'links:changed': []
  /** The picker was opened again: clear the search and focus it. */
  'links:pickerShown': []
  /** The pointer moved onto or off the pill. */
  'pill:hover': [hovered: boolean]
  'pill:placement': [edge: PillEdge, snap: boolean]
  /** Hides the pill while a Space switch settles, so it fades in at its new height instead of jumping. */
  'pill:switching': [switching: boolean]
  'samples:changed': []
  /** A rule was saved by voice, or its Undo ran out or was used. */
  'style:recentRuleChanged': [rule: RecentRule | null]
  'calls:offerChanged': [offer: CallOffer | null]
  'calls:countdownChanged': [countdown: EndCountdown | null]
  'updates:stateChanged': [state: UpdateState]
}

export type InvokeChannel = keyof InvokeChannels
export type SendChannel = keyof SendChannels
export type EventChannel = keyof EventChannels

/** What the preload script exposes on `window.vocalis`. */
export interface Bridge {
  invoke<C extends InvokeChannel>(channel: C, ...args: InvokeChannels[C]['args']): Promise<InvokeChannels[C]['result']>
  send<C extends SendChannel>(channel: C, ...args: SendChannels[C]): void
  /** Subscribes to a main-process event. Returns the unsubscribe function. */
  on<C extends EventChannel>(channel: C, listener: (...args: EventChannels[C]) => void): () => void
}

export const INVOKE_CHANNELS: InvokeChannel[] = [
  'app:info',
  'settings:get',
  'settings:update',
  'secrets:status',
  'secrets:set',
  'providers:test',
  'permissions:get',
  'permissions:requestMicrophone',
  'permissions:requestAccessibility',
  'permissions:openSettings',
  'history:list',
  'history:delete',
  'history:clear',
  'history:stats',
  'history:retry',
  'history:retrying',
  'dictionary:list',
  'dictionary:save',
  'dictionary:delete',
  'snippets:list',
  'snippets:save',
  'snippets:delete',
  'notes:list',
  'notes:save',
  'notes:delete',
  'dictation:state',
  'dictation:start',
  'dictation:stop',
  'dictation:cancel',
  'clipboard:write',
  'shortcuts:capture',
  'polish:run',
  'meetings:state',
  'meetings:list',
  'meetings:get',
  'meetings:start',
  'meetings:stop',
  'meetings:update',
  'meetings:delete',
  'meetings:regenerate',
  'meetings:markdown',
  'meetings:export',
  'meetings:import',
  'meetings:importFrom',
  'imports:granolaOffer',
  'imports:dismissGranolaOffer',
  'imports:showGranola',
  'meetings:renameSpeaker',
  'meetings:audio',
  'meetings:deleteAudio',
  'meetings:setTranslation',
  'meetings:nameSpeaker',
  'meetings:confirmSpeaker',
  'meetings:assignSegment',
  'meetings:mergeSpeakers',
  'meetings:splitSpeaker',
  'meetings:speakerClip',
  'meetings:identifySpeakers',
  'meetings:refreshNames',
  'people:list',
  'voices:list',
  'voices:save',
  'voices:delete',
  'folders:list',
  'folders:save',
  'folders:delete',
  'todos:list',
  'todos:save',
  'todos:delete',
  'chat:list',
  'chat:send',
  'chat:clear',
  'calendar:upcoming',
  'calendar:refresh',
  'mcp:info',
  'answer:get',
  'answer:close',
  'links:picker',
  'links:list',
  'links:copy',
  'links:open',
  'links:pin',
  'links:delete',
  'links:clear',
  'links:showPicker',
  'links:hidePicker',
  'links:status',
  'shortcuts:status',
  'samples:list',
  'samples:add',
  'samples:delete',
  'voice:buildProfile',
  'style:recentRule',
  'style:undoRule',
  'calls:offer',
  'calls:respond',
  'calls:countdown',
  'calls:keepRecording',
  'pill:dictate',
  'pill:meeting',
  'updates:state',
  'updates:check',
  'updates:install',
]

export const SEND_CHANNELS: SendChannel[] = [
  'recorder:event',
  'meetingCapture:event',
  'pill:hitArea',
  'pill:layout',
  'pill:drag',
  'calls:bannerHover',
]

export const EVENT_CHANNELS: EventChannel[] = [
  'settings:changed',
  'dictation:stateChanged',
  'history:changed',
  'history:retrying',
  'recorder:command',
  'sound:play',
  'shortcuts:key',
  'hub:navigate',
  'meetingCapture:command',
  'meetings:stateChanged',
  'meetings:changed',
  'voices:changed',
  'meetings:segment',
  'meetings:partial',
  'meetings:translated',
  'todos:changed',
  'calendar:changed',
  'answer:changed',
  'links:changed',
  'links:pickerShown',
  'pill:hover',
  'pill:placement',
  'pill:switching',
  'samples:changed',
  'style:recentRuleChanged',
  'calls:offerChanged',
  'calls:countdownChanged',
  'updates:stateChanged',
]
