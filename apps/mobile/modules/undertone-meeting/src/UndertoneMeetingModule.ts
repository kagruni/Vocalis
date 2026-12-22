import { NativeModule, requireOptionalNativeModule } from 'expo'
import type {
  EventReminder,
  MeetingCaptureStatus,
  MeetingStartOptions,
  MeetingStopResult,
  NotificationPermission,
  UndertoneMeetingEvents,
} from './UndertoneMeeting.types'

declare class UndertoneMeetingModule extends NativeModule<UndertoneMeetingEvents> {
  /** `file://` URI of the folder holding one sub-folder per meeting, or null without the module. */
  readonly recordingsDirectory: string | null
  /** Opens the microphone, starts the meeting's folder and the recording indicator. Call from the foreground. */
  startAsync(options: MeetingStartOptions): Promise<void>
  /** Stops recording, closes the files and removes the indicator. Safe to call when idle. */
  stopAsync(): Promise<MeetingStopResult>
  setTitle(title: string): void
  status(): MeetingCaptureStatus
  getNotificationPermissionAsync(): Promise<NotificationPermission>
  requestNotificationPermissionAsync(): Promise<NotificationPermission>
  /** Replaces every scheduled start-of-event reminder with these. Returns how many were scheduled. */
  scheduleEventRemindersAsync(events: EventReminder[]): Promise<number>
}

const native = requireOptionalNativeModule<UndertoneMeetingModule>('UndertoneMeeting')

/** False in a build without the native module (Expo Go, or a binary built before it was added). */
export const isAvailable = native !== null

function missing(): never {
  throw new Error('Meeting recording needs a development build of Undertone; this build has no meeting module.')
}

const unavailable = {
  recordingsDirectory: null,
  addListener: () => ({ remove() {} }),
  startAsync: async () => missing(),
  stopAsync: async (): Promise<MeetingStopResult> => ({ recordedMs: 0 }),
  setTitle: () => {},
  status: (): MeetingCaptureStatus => ({ recording: false, meetingId: null, paused: false, recordedMs: 0 }),
  getNotificationPermissionAsync: async (): Promise<NotificationPermission> => 'undetermined',
  requestNotificationPermissionAsync: async (): Promise<NotificationPermission> => 'undetermined',
  scheduleEventRemindersAsync: async (_events: EventReminder[]) => 0,
} as unknown as UndertoneMeetingModule

export default native ?? unavailable
