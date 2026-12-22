import { AppRegistry, Platform } from 'react-native'

/** The task name the meeting service starts (`MeetingRecordingService.KEEP_ALIVE_TASK`). */
export const MEETING_KEEP_ALIVE_TASK = 'UndertoneMeetingKeepAlive'

let registered = false

/**
 * Android only. While a meeting records, its foreground service holds this headless task open:
 * React Native stops JavaScript timers when the app is in the background unless a headless task
 * is running, and the live transcript's timeouts and reconnects depend on them. The task does
 * nothing and never settles; the service finishes it when the meeting stops. It only ever starts
 * while the app's JavaScript is already running (a meeting is started from the app), so
 * registering it here, rather than at bundle load, is enough.
 */
export function registerMeetingKeepAlive(): void {
  if (Platform.OS !== 'android' || registered) return
  registered = true
  AppRegistry.registerHeadlessTask(MEETING_KEEP_ALIVE_TASK, () => () => new Promise<void>(() => {}))
}
