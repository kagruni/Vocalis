// What the Notetaker needs from prebuild, beyond its native module
// (modules/undertone-meeting) and its Live Activity (MeetingActivityWidget in targets/ios/widgets):
// - iOS: background audio, so a meeting keeps recording with the screen locked; Live Activities;
//   the calendar purpose strings (the phone calendar files meetings under events).
// - Android: READ_CALENDAR only. expo-calendar's own config plugin (which Expo applies by itself)
//   also asks for WRITE_CALENDAR, which Undertone never needs, so that is removed here, and its
//   generic purpose strings are replaced with ones that say what the calendar is used for.
const { withAndroidManifest, withInfoPlist } = require('expo/config-plugins')

const TOOLS = 'http://schemas.android.com/tools'

const STRINGS = {
  NSCalendarsFullAccessUsageDescription:
    'Undertone reads your calendar to name and file meeting notes under the event you are in, and to remind you to take notes when an in-person meeting starts. Only the title and invitee names of the event you record are sent, with the transcript, to the AI provider you chose for writing notes.',
  // iOS 16 and earlier read this key; kept so older tooling finds a purpose string.
  NSCalendarsUsageDescription:
    'Undertone reads your calendar to name and file meeting notes under the event you are in. Only the title and invitee names of the event you record are sent, with the transcript, to the AI provider you chose for writing notes.',
  // The calendar library can also reach reminders, so iOS wants a purpose string for them;
  // Undertone never asks for that access.
  NSRemindersFullAccessUsageDescription: 'Undertone does not use your reminders.',
  NSRemindersUsageDescription: 'Undertone does not use your reminders.',
}

/** `list` with `item` added once. */
function withItem(list, item) {
  const items = Array.isArray(list) ? list : []
  return items.includes(item) ? items : [...items, item]
}

/** The Info.plist changes, pure, for tests. */
function applyInfoPlist(plist) {
  plist.UIBackgroundModes = withItem(plist.UIBackgroundModes, 'audio')
  plist.NSSupportsLiveActivities = true
  Object.assign(plist, STRINGS)
  return plist
}

/** READ_CALENDAR in, WRITE_CALENDAR out (whatever a library asks for). Pure, for tests. */
function applyCalendarPermissions(manifest) {
  manifest.manifest.$ = manifest.manifest.$ ?? {}
  manifest.manifest.$['xmlns:tools'] = TOOLS
  const kept = (manifest.manifest['uses-permission'] ?? []).filter(
    (entry) => !['android.permission.READ_CALENDAR', 'android.permission.WRITE_CALENDAR'].includes(entry.$?.['android:name']),
  )
  kept.push({ $: { 'android:name': 'android.permission.READ_CALENDAR' } })
  kept.push({ $: { 'android:name': 'android.permission.WRITE_CALENDAR', 'tools:node': 'remove' } })
  manifest.manifest['uses-permission'] = kept
  return manifest
}

/** @type {import('expo/config-plugins').ConfigPlugin} */
function withUndertoneMeetings(config) {
  config = withInfoPlist(config, (mod) => {
    mod.modResults = applyInfoPlist(mod.modResults)
    return mod
  })
  return withAndroidManifest(config, (mod) => {
    mod.modResults = applyCalendarPermissions(mod.modResults)
    return mod
  })
}

module.exports = withUndertoneMeetings
module.exports.applyInfoPlist = applyInfoPlist
module.exports.applyCalendarPermissions = applyCalendarPermissions
module.exports.STRINGS = STRINGS
