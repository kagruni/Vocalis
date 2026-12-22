import type { KeyboardStatus } from './contract'

/** How far keyboard setup has got, from what the keyboard and iOS report. */
export interface KeyboardSetupState {
  /** In Settings → Keyboards. `null`: unknown, because the keyboard has not reported in yet. */
  added: boolean | null
  /** Full Access is on (the keyboard could write its status file, which needs it). */
  fullAccess: boolean
  /** The engine that last recorded, in words, if any. */
  lastEngine: string | null
  lastProblem: string | null
}

export const ENGINE_NAMES: Record<string, string> = {
  inKeyboard: 'In the keyboard',
  session: 'Background session',
  app: 'Recording in the app',
}

/**
 * The keyboard writes its status (with `seenAt`) each time it appears and can reach the shared
 * container, which needs Full Access; so a status file means both "added" and "Full Access on".
 * iOS offers no documented way to ask whether a keyboard is added, so without one it is unknown.
 */
export function keyboardSetupState(status: KeyboardStatus | null): KeyboardSetupState {
  const reported = !!status && status.seenAt > 0 && status.hasFullAccess
  return {
    added: reported ? true : null,
    fullAccess: reported,
    lastEngine: status?.lastWorkingEngine ? (ENGINE_NAMES[status.lastWorkingEngine] ?? status.lastWorkingEngine) : null,
    lastProblem: status?.lastProblem ?? null,
  }
}
