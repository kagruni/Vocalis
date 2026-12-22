import { NativeModule, requireOptionalNativeModule } from 'expo'

export interface KeyboardStatus {
  /** Turned on in Settings → Keyboards. */
  enabled: boolean
  /** The keyboard Android currently uses. */
  selected: boolean
}

declare class UndertoneImeModule extends NativeModule<Record<never, never>> {
  getStatus(): KeyboardStatus
  openSettings(): void
  showPicker(): Promise<void>
}

/** Null on iOS, on the web, and in a build without the module. */
export const UndertoneIme = requireOptionalNativeModule<UndertoneImeModule>('UndertoneIme')
