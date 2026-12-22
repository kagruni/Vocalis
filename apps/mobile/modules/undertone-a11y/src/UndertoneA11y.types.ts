/** How the bubble opens the microphone with another app in front. */
export type MicPathId = 'foregroundService' | 'inService' | 'trampoline'

export type BubbleSize = 'small' | 'medium' | 'large'

export interface HiddenApp {
  packageName: string
  label: string
}

/** Why the bubble is or is not on screen, as the service last decided. */
export type BubbleVisibility =
  | 'SERVICE_OFF'
  | 'SHOW'
  | 'SHOW_BUSY'
  | 'HIDDEN_NO_FIELD'
  | 'HIDDEN_SECRET_FIELD'
  | 'HIDDEN_NUMERIC_FIELD'
  | 'HIDDEN_APP_ON_LIST'
  | 'HIDDEN_OWN_APP'
  | 'HIDDEN_KEYBOARD_CLOSED'
  | 'HIDDEN_TURNED_OFF'
  | 'HIDDEN_NO_CONSENT'

export interface BubbleStatus {
  /** False in a build made with the bubble off: the accessibility service is not in the app at all. */
  serviceDeclared: boolean
  /** Switched on in Android's accessibility settings. */
  serviceEnabled: boolean
  /** Connected right now. */
  serviceRunning: boolean
  /** The user accepted the current in-app disclosure. */
  consented: boolean
  consentVersion: number
  /** Epoch ms of the consent, 0 when none. */
  consentAt: number
  /** The disclosure version this build asks for. */
  disclosureVersion: number
  /** The user's on/off switch. */
  enabled: boolean
  size: BubbleSize
  haptics: boolean
  micPath: 'auto' | MicPathId
  rememberedMicPath: MicPathId | null
  /** The last attempt on each path: `<epoch ms>:ok` or `<epoch ms>:failed: <reason>`. */
  micAttempts: Partial<Record<MicPathId, string>>
  hiddenApps: HiddenApp[]
  visibility: BubbleVisibility
  sdkInt: number
  notificationsAllowed: boolean
}

/** `shown`: an answer to a question about the screen, shown in a card rather than typed. */
export type DeliveryResult = 'pasted' | 'copied' | 'shown' | 'cancelled'

export interface PermissionResponse {
  status: 'granted' | 'denied' | 'undetermined'
  granted: boolean
  canAskAgain: boolean
}

export type UndertoneA11yEvents = {
  onCancelDictation(event: { id: string }): void
  onStatusChange(status: BubbleStatus): void
}
