// What the app and the iOS keyboard share, by name. The Swift side has the same values in
// native/UndertoneKit/Sources/UndertoneKit/SharedContract.swift; tests/keyboardContract.test.ts
// checks that the two agree.

export const SCHEMA_VERSION = 1

/** Files and folders inside the App Group container. */
export const SharedFiles = {
  /** What the keyboard needs from settings and the database; written by the app. */
  snapshot: 'keyboard/snapshot.json',
  /** Written by the keyboard whenever it appears with Full Access. */
  keyboardStatus: 'keyboard/status.json',
  /** Finished keyboard dictations, for the app to add to History. */
  pendingDirectory: 'pending',
  /** Engine A: audio the keyboard is recording or keeps for Retry. */
  captureDirectory: 'keyboard/capture',
  /** Engine B: audio the session recorded for the keyboard. */
  sessionAudioDirectory: 'session/audio',
  /** Engine C: the keyboard's request (field context). */
  handoffRequest: 'handoff/request.json',
  /** Engine C: the finished text, for the keyboard's Insert button. */
  handoffResult: 'handoff/result.json',
} as const

/** Darwin notification names. They carry no data; the matching file does. */
export const SharedNotifications = {
  snapshotChanged: 'com.undertone.mobile.keyboard.snapshot-changed',
  pendingAdded: 'com.undertone.mobile.keyboard.pending-added',
  sessionCommand: 'com.undertone.mobile.session.command',
  sessionState: 'com.undertone.mobile.session.state',
  handoffResult: 'com.undertone.mobile.handoff.result',
} as const

/** Deep links the keyboard opens. Expo Router serves them from src/app/keyboard/. */
export const KeyboardLinks = {
  session: 'undertone://keyboard/session',
  record: 'undertone://keyboard/record',
  setup: 'undertone://keyboard/setup',
} as const

/** API keys in the shared Keychain group: generic passwords, this service, these accounts. */
export const SharedKeychain = {
  service: 'com.undertone.mobile.keys',
  accounts: { transcription: 'transcription', cleanup: 'cleanup' },
} as const

/** Engine C's request, written by the keyboard (`HandoffRequest` in Swift). */
export interface HandoffRequest {
  id: string
  createdAt: number
  category: string
  style: string
  textBeforeCursor?: string | null
  textAfterCursor?: string | null
}

/** Engine C's result, written by the app (`HandoffResult` in Swift). */
export interface HandoffResult {
  id: string
  createdAt: number
  text: string
}

/** Written by the keyboard (`KeyboardStatus` in Swift). */
export interface KeyboardStatus {
  seenAt: number
  hasFullAccess: boolean
  lastWorkingEngine?: string | null
  lastProblem?: string | null
}
