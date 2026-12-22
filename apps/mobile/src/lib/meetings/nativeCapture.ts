import { UndertoneMeeting } from '../../../modules/undertone-meeting'
import { base64ToPcm } from './base64'
import type { CaptureEvent, MeetingCapture } from './notetaker'

/** The `undertone-meeting` native module as the Notetaker's `MeetingCapture`. */
export const nativeMeetingCapture: MeetingCapture = {
  start: (options) => UndertoneMeeting.startAsync(options),
  stop: () => UndertoneMeeting.stopAsync(),
  setTitle: (title) => UndertoneMeeting.setTitle(title),
  subscribe(listener: (event: CaptureEvent) => void) {
    const subscriptions = [
      UndertoneMeeting.addListener('onAudio', (event) => listener({ type: 'audio', pcm: base64ToPcm(event.pcm), recordedMs: event.recordedMs })),
      UndertoneMeeting.addListener('onLevel', (event) => listener({ type: 'level', level: event.level, recordedMs: event.recordedMs })),
      UndertoneMeeting.addListener('onPaused', (event) => listener({ type: 'paused', reason: event.reason, recordedMs: event.recordedMs })),
      UndertoneMeeting.addListener('onResumed', (event) => listener({ type: 'resumed', gapMs: event.gapMs, recordedMs: event.recordedMs })),
      UndertoneMeeting.addListener('onStopRequested', () => listener({ type: 'stopRequested' })),
      UndertoneMeeting.addListener('onFailed', (event) => listener({ type: 'failed', message: event.message })),
    ]
    return () => {
      for (const subscription of subscriptions) subscription.remove()
    }
  },
}
