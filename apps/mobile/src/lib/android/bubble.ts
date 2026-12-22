import { useCallback, useEffect, useState } from 'react'
import { AppState, Platform } from 'react-native'
import { UndertoneA11y, type BubbleStatus } from '../../../modules/undertone-a11y'
import { UndertoneIme, type KeyboardStatus } from '../../../modules/undertone-ime'
import type { MobileSettings } from '../settings'
import { visiblePolishPrompts } from '../writing'

/** True on Android builds that include the bubble module. */
export const bubbleAvailable = Platform.OS === 'android' && UndertoneA11y !== null

/** The bubble's status, refreshed when the app comes back to the front (e.g. from system settings). */
export function useBubbleStatus(): { status: BubbleStatus | null; refresh(): void } {
  const read = useCallback((): BubbleStatus | null => {
    try {
      return UndertoneA11y?.getStatus() ?? null
    } catch {
      return null
    }
  }, [])
  const [status, setStatus] = useState<BubbleStatus | null>(read)
  const refresh = useCallback(() => setStatus(read()), [read])
  useEffect(() => {
    const native = UndertoneA11y
    if (!native) return
    const changes = native.addListener('onStatusChange', setStatus)
    const focus = AppState.addEventListener('change', (state) => state === 'active' && refresh())
    return () => {
      changes.remove()
      focus.remove()
    }
  }, [refresh])
  return { status, refresh }
}

export function useKeyboardStatus(): { status: KeyboardStatus | null; refresh(): void } {
  const read = useCallback((): KeyboardStatus | null => {
    try {
      return UndertoneIme?.getStatus() ?? null
    } catch {
      return null
    }
  }, [])
  const [status, setStatus] = useState<KeyboardStatus | null>(read)
  const refresh = useCallback(() => setStatus(read()), [read])
  useEffect(() => {
    if (!UndertoneIme) return
    const focus = AppState.addEventListener('change', (state) => state === 'active' && refresh())
    return () => focus.remove()
  }, [refresh])
  return { status, refresh }
}

/** Mirrors the app settings the bubble and keyboard read natively. */
export function syncBubblePreferences(settings: MobileSettings): void {
  try {
    UndertoneA11y?.setHaptics(settings.feedback.haptics)
    UndertoneA11y?.setPolishPrompts(JSON.stringify(visiblePolishPrompts(settings.polish.prompts).map(({ id, name }) => ({ id, name }))))
  } catch {
    // An older build without the function: nothing to keep in step.
  }
}
