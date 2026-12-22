// Undertone's widget extension, added at prebuild by @bacons/apple-targets:
// the Home and Lock Screen widgets (last transcript, dictate, meeting notes), the Control
// Center controls, the recording Live Activity with Stop and Cancel, and the Notetaker's meeting
// Live Activity with Stop (MeetingActivityWidget.swift; Shared/UndertoneMeetingAttributes.swift
// is identical to modules/undertone-meeting's, checked by tests/meetingNative.test.ts). They share
// one extension because @bacons/apple-targets supports a single `widget` target per app: a second
// one was taken for this one at prebuild and crashed it. Kit/ is a copy of
// native/UndertoneKit and Shared/UndertoneRecordingAttributes.swift one of
// modules/undertone-activity (scripts/sync-native-kit.mjs). Shared/UndertoneIntents.swift is
// also compiled into the app by plugins/withUndertoneAppIntents.js, so the Live Activity's
// buttons run in the app, where the recording is.
const identity = require('../../../identity')

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = () => ({
  type: 'widget',
  name: 'UndertoneWidgets',
  displayName: identity.name,
  bundleIdentifier: identity.widgetsBundleId,
  deploymentTarget: '18.0',
  frameworks: ['WidgetKit', 'SwiftUI', 'ActivityKit', 'AppIntents'],
  entitlements: {
    // The last transcript for the widgets, and app commands, travel through this container.
    'com.apple.security.application-groups': [identity.appGroup],
  },
})
