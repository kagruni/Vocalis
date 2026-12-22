/**
 * Bubble and keyboard dictations are saved to History by a headless task that may run while the
 * app is open; this tells the open screens to reload. Plain TypeScript, no React Native.
 */
const listeners = new Set<() => void>()

export function onExternalHistoryChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function externalHistoryChanged(): void {
  for (const listener of listeners) listener()
}

type RuleSaver = (rule: { text: string; scope: import('@undertone/core/types').PreferenceScope }) => void

let ruleSaver: RuleSaver | null = null

/**
 * The open app's way of saving a rule spoken in command mode, so the settings on screen and on
 * disk stay one. Without the app open, the headless task saves to the settings file itself.
 */
export function setRuleSaver(saver: RuleSaver | null): void {
  ruleSaver = saver
}

export function currentRuleSaver(): RuleSaver | null {
  return ruleSaver
}
