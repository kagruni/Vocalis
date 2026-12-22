import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MEETING_KEEP_ALIVE_TASK } from '../src/lib/meetings/keepAlive.web'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

describe('the Notetaker’s native configuration', () => {
  it('gives the app background audio, Live Activities and calendar purpose strings', () => {
    const plugin = require(join(root, 'plugins/withUndertoneMeetings.js'))
    const plist = plugin.applyInfoPlist({ UIBackgroundModes: ['audio', 'fetch'] })
    expect(plist.UIBackgroundModes).toEqual(['audio', 'fetch'])
    expect(plist.NSSupportsLiveActivities).toBe(true)
    expect(plist.NSCalendarsFullAccessUsageDescription).toMatch(/title and invitee names of the event you record are sent, with the transcript, to the AI provider you chose/)
    expect(plugin.applyInfoPlist({}).UIBackgroundModes).toEqual(['audio'])
    // expo-calendar's generic strings are replaced with ones that say what the calendar is for.
    expect(plugin.applyInfoPlist({ NSCalendarsUsageDescription: 'Allow $(PRODUCT_NAME) to access your calendars' }).NSCalendarsUsageDescription).toMatch(/file meeting notes/)
  })

  it('asks Android for reading the calendar only', () => {
    const plugin = require(join(root, 'plugins/withUndertoneMeetings.js'))
    const manifest = plugin.applyCalendarPermissions({
      manifest: { $: {}, 'uses-permission': [{ $: { 'android:name': 'android.permission.WRITE_CALENDAR' } }, { $: { 'android:name': 'android.permission.RECORD_AUDIO' } }] },
    })
    expect(manifest.manifest['uses-permission']).toEqual([
      { $: { 'android:name': 'android.permission.RECORD_AUDIO' } },
      { $: { 'android:name': 'android.permission.READ_CALENDAR' } },
      { $: { 'android:name': 'android.permission.WRITE_CALENDAR', 'tools:node': 'remove' } },
    ])
  })

  it('is in the app config, and the Live Activity is in the widget extension\'s bundle', () => {
    expect(read('app.config.ts')).toContain("'./plugins/withUndertoneMeetings'")
    // @bacons/apple-targets supports one widget-type target, so the meeting Live Activity is part
    // of the widgets extension rather than an extension of its own.
    const widgetTargets = readdirSync(join(root, 'targets/ios'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => require(join(root, 'targets/ios', entry.name, 'expo-target.config.js'))({}))
      .filter((target: { type: string }) => target.type === 'widget')
    expect(widgetTargets).toHaveLength(1)
    expect(widgetTargets[0].frameworks).toEqual(expect.arrayContaining(['ActivityKit', 'AppIntents']))
    expect(read('targets/ios/widgets/UndertoneWidgets.swift')).toMatch(/MeetingActivityWidget\(\)/)
  })

  it('keeps the Live Activity attributes identical in the app and the widget', () => {
    expect(read('targets/ios/widgets/Shared/UndertoneMeetingAttributes.swift')).toBe(read('modules/undertone-meeting/ios/UndertoneMeetingAttributes.swift'))
    // The Stop button's signal, posted by the widget and observed by the module.
    expect(read('targets/ios/widgets/MeetingActivityWidget.swift')).toContain('UndertoneMeetingSignals.stop')
    expect(read('modules/undertone-meeting/ios/UndertoneMeetingModule.swift')).toContain('observe(UndertoneMeetingSignals.stop)')
  })

  it('declares the Android recording service with the microphone type, and the keep-alive task by one name', () => {
    const manifest = read('modules/undertone-meeting/android/src/main/AndroidManifest.xml')
    expect(manifest).toMatch(/android:name="com\.undertone\.meeting\.MeetingRecordingService"[\s\S]*?android:foregroundServiceType="microphone"/)
    expect(manifest).toContain('android.permission.FOREGROUND_SERVICE_MICROPHONE')
    expect(manifest).toContain('com.undertone.meeting.EventReminderReceiver')
    expect(read('modules/undertone-meeting/android/src/main/java/com/undertone/meeting/MeetingRecordingService.kt')).toContain(`KEEP_ALIVE_TASK = "${MEETING_KEEP_ALIVE_TASK}"`)
    expect(read('src/lib/meetings/keepAlive.ts')).toContain(`MEETING_KEEP_ALIVE_TASK = '${MEETING_KEEP_ALIVE_TASK}'`)
  })

  it('writes the same manifest keys on both platforms as the app reads', () => {
    const swift = read('native/UndertoneKit/Sources/UndertoneKit/MeetingCapture.swift')
    const kotlin = read('modules/undertone-meeting/android/src/main/java/com/undertone/meeting/logic/MeetingParts.kt')
    const reader = read('src/lib/meetings/audioParts.ts')
    for (const key of ['version', 'meetingId', 'title', 'sampleRate', 'startedAt', 'state', 'recordedMs', 'partMs', 'gaps', 'atMs', 'gapMs', 'reason', 'pausedReason', 'pausedAt']) {
      expect(swift).toMatch(new RegExp(`\\bvar ${key}\\b`))
      expect(kotlin).toContain(`\\"${key}\\"`)
      expect(reader).toContain(key)
    }
    expect(swift).toContain('static let manifestName = "capture.json"')
    expect(kotlin).toContain('const val MANIFEST = "capture.json"')
    expect(reader).toContain("MANIFEST_NAME = 'capture.json'")
  })

  it('tells the keyboard and the bubble that dictation waits, through the flag the module writes', () => {
    expect(read('modules/undertone-meeting/android/src/main/java/com/undertone/meeting/MeetingRecordingService.kt')).toContain('KEY = "meeting.recording.pid"')
    expect(read('modules/undertone-a11y/android/src/main/java/com/undertone/a11y/DictationEngine.kt')).toContain('getInt("meeting.recording.pid", 0)')
    expect(read('modules/undertone-meeting/ios/UndertoneMeetingModule.swift')).toContain('static let relativePath = "meeting/recording"')
    expect(read('targets/ios/keyboard/KeyboardController.swift')).toContain('layout.url("meeting/recording")')
  })
})
