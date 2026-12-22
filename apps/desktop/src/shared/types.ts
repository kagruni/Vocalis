/**
 * Types that only make sense inside the desktop app: messages between Electron's main process
 * and its windows, macOS permissions, and what the hub shows about this install. Everything the
 * apps share lives in `@undertone/core/types`.
 */
import type { CopiedLink } from '@undertone/core/links'
import type { Platform, Speaker } from '@undertone/core/types'

export type PermissionState = 'granted' | 'denied' | 'unknown' | 'not-needed'

export interface Permissions {
  microphone: PermissionState
  /** macOS Accessibility, required to watch the hotkey and to paste. */
  accessibility: PermissionState
  /** macOS Screen Recording, required to record a call's audio and to answer questions about the screen. */
  screen: PermissionState
}

export interface AppInfo {
  name: string
  version: string
  platform: Platform
  /** Whether keystrokes are being observed, i.e. the hotkey can fire. */
  inputAvailable: boolean
  /** Whether the optional native macOS helper is running (enables the Fn key). */
  nativeHelper: boolean
  secretsEncrypted: boolean
}

/** Main → pill: drive the microphone. */
export type RecorderCommand =
  | { type: 'start'; sessionId: string; deviceId: string | null }
  | { type: 'stop'; sessionId: string }
  | { type: 'cancel'; sessionId: string }

/** Pill → main: what the microphone is doing. */
export type RecorderEvent =
  | { type: 'started'; sessionId: string }
  | { type: 'chunk'; sessionId: string; pcm: ArrayBuffer }
  | { type: 'stopped'; sessionId: string }
  | { type: 'error'; sessionId: string; message: string }

/** Main → pill: drive the two-channel meeting capture. */
export type MeetingCaptureCommand =
  | {
      type: 'start'
      meetingId: string
      micDeviceId: string | null
      systemAudio: 'loopback' | 'device' | 'off'
      systemDeviceId: string | null
      /** Also record each channel compressed, to keep the meeting's audio. */
      keepAudio: boolean
    }
  | { type: 'stop'; meetingId: string }

/** Pill → main. */
export type MeetingCaptureEvent =
  | { type: 'started'; meetingId: string; systemAudio: boolean; warning: string | null }
  | { type: 'chunk'; meetingId: string; channel: Speaker; pcm: ArrayBuffer }
  /** A piece of the compressed recording (Opus in WebM). Each `part` is a self-contained file. */
  | { type: 'audio'; meetingId: string; channel: Speaker; part: number; data: ArrayBuffer }
  | { type: 'stopped'; meetingId: string }
  | { type: 'error'; meetingId: string; message: string }

/** How another program is told to launch the notes server (Model Context Protocol). */
export interface McpInfo {
  command: string
  args: string[]
  /** Ready-to-paste JSON for an MCP client's configuration. */
  config: string
}

/** What the meeting page says about a meeting's saved audio. */
export interface MeetingAudioInfo {
  bytes: number
  /** Epoch ms after which the audio is deleted; `null` when it is kept until deleted by hand. */
  keptUntil: number | null
}

/** Who a line or voice is given to: a voice of the meeting, a known person, or a new name. */
export type SpeakerTarget = { speakerId: string } | { personId: string } | { name: string }

/**
 * A few seconds of one voice. `wav` is ready to play; `webm` is a whole kept part to decode in
 * the page and play from `offsetMs`; `none` says why there is nothing to hear.
 */
export type SpeakerClip =
  | { kind: 'wav'; data: Uint8Array; durationMs: number }
  | { kind: 'webm'; data: Uint8Array; offsetMs: number; durationMs: number }
  | { kind: 'none'; message: string }

/** What to import: a Granola CSV, an Otter zip or unpacked folder, or one transcript or notes file. */
export type ImportChoice = 'granola' | 'otter-zip' | 'otter-folder' | 'file'

/** Whether the copied-link shortcut is registered with the system. */
export interface LinkShortcutStatus {
  /**
   * `off`: no chord set or link history switched off. `invalid`: the chord cannot be a system
   * shortcut. `unavailable`: another app holds it or the system refused. `paused`: a new
   * shortcut is being recorded.
   */
  state: 'off' | 'active' | 'invalid' | 'unavailable' | 'paused'
  /** The Electron accelerator, e.g. `Alt+K`. */
  accelerator: string | null
}

export interface LinksStatus {
  shortcut: LinkShortcutStatus
  count: number
}

/** Whether the hands-free shortcut is registered with the system. */
export interface ShortcutsStatus {
  handsFree: LinkShortcutStatus
}

/** What the copied-link picker lists. */
export interface LinkPickerView {
  pinned: CopiedLink[]
  recent: CopiedLink[]
  frequent: CopiedLink[]
  /** Search results; `null` with an empty search box. */
  results: CopiedLink[] | null
}

/** A rectangle in a window, in CSS pixels. */
export interface WindowRect {
  x: number
  y: number
  width: number
  height: number
}

/** A rule just saved by voice in command mode, while it can still be undone. */
export interface RecentRule {
  preferenceId: string
  /** The confirmation shown on the pill, e.g. "Saved: no exclamation marks · Email". */
  message: string
  /** Epoch ms after which Undo is no longer offered. */
  expiresAt: number
}

/** How retrying a failed dictation went. The text is never pasted; Paste last transcript offers it. */
export type HistoryRetryResult = { ok: true; text: string } | { ok: false; message: string }

/** Where the app's self-update stands, as the hub and the menu-bar menu show it. */
export interface UpdateState {
  currentVersion: string
  /** Why this copy cannot update itself (a development build, not macOS, no feed); `null` when it can. */
  unavailable: string | null
  status: 'idle' | 'checking' | 'up-to-date' | 'downloading' | 'ready' | 'error'
  /** The version being downloaded, or downloaded and waiting for a restart. */
  version: string | null
  /** Percent downloaded, while downloading. */
  progress: number | null
  releaseNotes: string | null
  /** This version is older than the feed's minimum supported version: the update must be installed. */
  required: boolean
  /** A restart was asked for (or is due) but waits for the recording in progress to finish. */
  waitingFor: 'meeting' | 'dictation' | null
  /** Epoch ms of the last completed check. */
  checkedAt: number | null
  error: string | null
}
