import { NativeModule, requireOptionalNativeModule } from 'expo'
import type { BubbleSize, BubbleStatus, DeliveryResult, MicPathId, PermissionResponse, UndertoneA11yEvents } from './UndertoneA11y.types'

declare class UndertoneA11yModule extends NativeModule<UndertoneA11yEvents> {
  getStatus(): BubbleStatus
  /** Records that the user accepted disclosure [version]; also switches the bubble on. */
  recordConsent(version: number): BubbleStatus
  withdrawConsent(): BubbleStatus
  setEnabled(enabled: boolean): BubbleStatus
  setSize(size: BubbleSize): BubbleStatus
  setMicPath(path: 'auto' | MicPathId): BubbleStatus
  setHaptics(enabled: boolean): void
  /** The polish prompts the bubble's and keyboard's menus list, as `[{ id, name }]` JSON. */
  setPolishPrompts(json: string): void
  hideApp(packageName: string, label: string): BubbleStatus
  unhideApp(packageName: string): BubbleStatus
  openAccessibilitySettings(): void
  openNotificationSettings(): void
  requestNotificationPermissionAsync(): Promise<PermissionResponse>
  /** Hands the finished text of a bubble or keyboard dictation back to be inserted. */
  deliverDictation(id: string, text: string): Promise<DeliveryResult>
  failDictation(id: string, message: string, notice: boolean): Promise<void>
  isDictationPending(id: string): boolean
}

/** Null on iOS, on the web, and in a build without the module. */
const native = requireOptionalNativeModule<UndertoneA11yModule>('UndertoneA11y')

export const isAvailable = native !== null

export default native
