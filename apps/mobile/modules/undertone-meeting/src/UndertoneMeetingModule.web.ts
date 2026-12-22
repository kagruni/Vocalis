import type { EventReminder, MeetingCaptureStatus, MeetingStopResult, NotificationPermission } from './UndertoneMeeting.types'

// The web build previews the screens; it does not record meetings.

export const isAvailable = false

export default {
  recordingsDirectory: null as string | null,
  addListener: () => ({ remove() {} }),
  startAsync: async (): Promise<void> => {
    throw new Error('Meeting recording is not available in the web preview.')
  },
  stopAsync: async (): Promise<MeetingStopResult> => ({ recordedMs: 0 }),
  setTitle: (_title: string): void => {},
  status: (): MeetingCaptureStatus => ({ recording: false, meetingId: null, paused: false, recordedMs: 0 }),
  getNotificationPermissionAsync: async (): Promise<NotificationPermission> => 'undetermined',
  requestNotificationPermissionAsync: async (): Promise<NotificationPermission> => 'undetermined',
  scheduleEventRemindersAsync: async (_events: EventReminder[]): Promise<number> => 0,
}
