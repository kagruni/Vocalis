// The web preview has no bubble or keyboard.
import type { BubbleStatus } from '../../../modules/undertone-a11y'
import type { KeyboardStatus } from '../../../modules/undertone-ime'

export const bubbleAvailable = false
export function useBubbleStatus(): { status: BubbleStatus | null; refresh(): void } {
  return { status: null, refresh: () => {} }
}
export function useKeyboardStatus(): { status: KeyboardStatus | null; refresh(): void } {
  return { status: null, refresh: () => {} }
}
export function syncBubblePreferences(): void {}
