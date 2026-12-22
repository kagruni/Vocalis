import type { HandoffRequest, HandoffResult, KeyboardStatus } from './contract'
import type { AudioFolder, QueueFolder } from './pendingQueue'

/**
 * The app's line to the iOS keyboard: the App Group container and Darwin notifications, through
 * the undertone-shared module. This file is the stand-in for Android and the web, where there is
 * no iOS keyboard; bridge.ios.ts is the real one.
 */
export interface KeyboardBridge {
  /** False where there is no iOS keyboard to talk to. */
  readonly available: boolean
  /** Writes the keyboard snapshot and tells the keyboard to reload it. */
  writeSnapshot(json: string): void
  /** The keyboard's pending queue, or `null`. */
  pendingFolder(): QueueFolder | null
  /** Where audio of dictations the keyboard never finished can be left behind. */
  leftoverAudioFolders(): AudioFolder[]
  /** Called when the keyboard adds to the pending queue. Returns an unsubscribe function. */
  onPendingAdded(listener: () => void): () => void
  readStatus(): KeyboardStatus | null
  readHandoffRequest(): HandoffRequest | null
  /** Leaves an engine-C result for the keyboard's Insert button and tells the keyboard. */
  writeHandoffResult(result: HandoffResult): void
  clearHandoffRequest(): void
}

export const keyboardBridge: KeyboardBridge = {
  available: false,
  writeSnapshot: () => {},
  pendingFolder: () => null,
  leftoverAudioFolders: () => [],
  onPendingAdded: () => () => {},
  readStatus: () => null,
  readHandoffRequest: () => null,
  writeHandoffResult: () => {},
  clearHandoffRequest: () => {},
}
