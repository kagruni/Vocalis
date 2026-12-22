/** What a Live Activity shows (iOS). Android ignores it: its recordings show a notification instead. */
export interface ActivityState {
  /** `dictation` for in-app dictation. Keyboard sessions start their own natively. */
  kind: 'dictation'
  phase: 'recording' | 'processing'
  /** Epoch ms when recording started, for the timer. */
  startedAt: number
  /** A short line under the title, e.g. "Writing your text…". */
  detail?: string | null
}

/** Something shared to Undertone from another app (Android share target), ready to use. */
export interface SharedItem {
  /** `polish` from "Polish with Undertone", `ask` from "Ask Undertone". */
  action: 'polish' | 'ask'
  text: string | null
  /** A shared picture, already scaled down and JPEG-encoded for a model. */
  image: { mediaType: 'image/jpeg'; base64: string } | null
  /** A `file://` URI of the scaled picture, for showing it. */
  imageUri: string | null
  receivedAt: number
}

export type RecordingCommand = 'stop' | 'cancel'

export type UndertoneActivityEvents = {
  /** iOS: Stop or Cancel was pressed on the Live Activity or run as a Shortcut. */
  onCommand(event: { action: RecordingCommand }): void
}
