import { NativeModule, requireOptionalNativeModule } from 'expo'
import type { SessionStatus, SpeechPermission, StartOptions, UndertoneSessionEvents } from './UndertoneSession.types'

declare class UndertoneSessionModule extends NativeModule<UndertoneSessionEvents> {
  /** Opens the microphone in the background so the keyboard can dictate (engine B). */
  startAsync(options: StartOptions): Promise<SessionStatus>
  /** Ends the session and closes the microphone. */
  stopAsync(): Promise<void>
  status(): SessionStatus
  /**
   * On-device speech recognition, for the partial text the keyboard shows while you speak.
   * Granted to the app and shared with the keyboard. Optional: dictation works without it.
   */
  speechPermission(): SpeechPermission
  requestSpeechPermissionAsync(): Promise<SpeechPermission>
}

const native = requireOptionalNativeModule<UndertoneSessionModule>('UndertoneSession')

/** False on Android, on the web, and in a build without the module. */
export const isAvailable = native !== null

export default native
