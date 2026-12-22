// The app's side of the other ways in: the iOS Live Activity while
// an in-app dictation records, its Stop and Cancel buttons (App Intents), the widgets' last
// transcript, and on Android what the share target received. Everything is a no-op where the
// native module is missing (the web preview, tests).

import { UndertoneActivity, type RecordingCommand, type SharedItem } from '../../modules/undertone-activity'

export type { RecordingCommand, SharedItem }
export { activityPlan, type ActivityPlan } from './activityPlan'

export const surfaces = {
  available: UndertoneActivity !== null,

  showActivity(phase: 'recording' | 'processing', startedAt: number): void {
    try {
      UndertoneActivity?.showActivity({
        kind: 'dictation',
        phase,
        startedAt,
        detail: phase === 'processing' ? 'Writing your text…' : null,
      })
    } catch {
      // Live Activities switched off, or too many running: the dictation goes on without one.
    }
  },

  endActivity(): void {
    try {
      UndertoneActivity?.endActivity()
    } catch {
      // Already gone.
    }
  },

  /** Stop and Cancel from the Live Activity or Shortcuts. Returns the unsubscribe. */
  onCommand(listener: (action: RecordingCommand) => void): () => void {
    if (!UndertoneActivity) return () => {}
    const subscription = UndertoneActivity.addListener('onCommand', (event) => listener(event.action))
    // A command sent while JavaScript was not listening yet (the app was just woken by it).
    const pending = UndertoneActivity.takePendingCommand()
    if (pending) listener(pending)
    return () => subscription.remove()
  },

  /** The widgets' "last transcript". `null` clears it (history off, or nothing yet). */
  setLastTranscript(text: string | null, createdAt: number): void {
    try {
      UndertoneActivity?.setLastTranscript(text, createdAt)
    } catch {
      // Widgets are a convenience; never let them break the app.
    }
  },

  /** True once for a launch token Undertone's own surfaces put in a deep link (src/lib/linkGate.ts). */
  consumeLaunchToken(token: string): boolean {
    try {
      return UndertoneActivity?.consumeLaunchToken(token) ?? false
    } catch {
      return false
    }
  },

  takeSharedItem(id: string): SharedItem | null {
    try {
      return UndertoneActivity?.takeSharedItem(id) ?? null
    } catch {
      return null
    }
  },
}
