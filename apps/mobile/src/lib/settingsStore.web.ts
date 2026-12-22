import { parseSettings, serializeSettings, type MobileSettings } from './settings'

const KEY = 'undertone.settings'

export function loadSettings(): MobileSettings {
  let text: string | null = null
  try {
    text = globalThis.localStorage?.getItem(KEY) ?? null
  } catch {
    // Storage switched off; start from the defaults.
  }
  const settings = parseSettings(text)
  // Keep what parsing changed (the once-per-install model check), so it is not redone.
  if (text !== null && serializeSettings(settings) !== text) saveSettings(settings)
  return settings
}

export function saveSettings(settings: MobileSettings): void {
  try {
    globalThis.localStorage?.setItem(KEY, serializeSettings(settings))
  } catch {
    // Private browsing or storage switched off; the preview just forgets.
  }
}
