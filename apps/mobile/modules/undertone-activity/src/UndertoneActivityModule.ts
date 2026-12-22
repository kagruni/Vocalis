import { NativeModule, requireOptionalNativeModule } from 'expo'
import type { ActivityState, RecordingCommand, SharedItem, UndertoneActivityEvents } from './UndertoneActivity.types'

declare class UndertoneActivityModule extends NativeModule<UndertoneActivityEvents> {
  /** iOS: shows or updates the recording Live Activity. False when Live Activities are off. */
  showActivity(state: ActivityState): boolean
  /** iOS: ends the in-app recording's Live Activity. */
  endActivity(): void
  /**
   * The newest transcript for the widgets ("Last transcript"), or null to clear it. Only called
   * while history is on; with "never store data locally" the widgets show none.
   */
  setLastTranscript(text: string | null, createdAt: number): void
  /** iOS: a Stop or Cancel left by an App Intent while the app was not listening, consumed once. */
  takePendingCommand(): RecordingCommand | null
  /**
   * Whether [token] (a deep link's `launch=…`) was left by Undertone's own tile, widget, app
   * shortcut (Android) or App Intent (iOS); true once per token. See src/lib/linkGate.ts.
   */
  consumeLaunchToken(token: string): boolean
  /** Android: what was shared to Undertone under [id] (from the share target's link), consumed once. */
  takeSharedItem(id: string): SharedItem | null
}

/** Null on the web and in a build without the module. */
const native = requireOptionalNativeModule<UndertoneActivityModule>('UndertoneActivity')

export const isAvailable = native !== null

export default native
