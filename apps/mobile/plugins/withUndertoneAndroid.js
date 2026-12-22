// Android build switches for the dictation bubble. The bubble's accessibility service, the
// recording service and the keyboard are declared in the manifests of modules/undertone-a11y and
// modules/undertone-ime and merged into the app at build time. Building with
// UNDERTONE_ANDROID_BUBBLE=off removes the accessibility service from the merged manifest, so a
// release can ship without it (for example, if Play refuses the accessibility declaration) while
// the Undertone Keyboard and in-app dictation keep working. The app sees this at run time
// (`serviceDeclared: false`) and hides everything about the bubble.
//
// It also removes permissions the app must not ask for. The prebuild template requests
// SYSTEM_ALERT_WINDOW ("display over other apps") in its main and debug manifests; the bubble is
// an accessibility overlay and does not need it, and Play reviews it as a sensitive permission.
// A `tools:node="remove"` entry in the main manifest drops it wherever a library adds it, and the
// debug manifest's own request is deleted, so debug builds tested on phones match release (only
// React Native's debug-only FPS overlay used it).
//
// Phase 5 adds the app shortcuts (long-press the icon: Dictate, Polish clipboard, Meeting notes).
// Static shortcuts name the app's package literally, so their XML is written here at prebuild
// from the configured package; the labels are string resources of modules/undertone-activity.
// They open the app through TrustedLaunchActivity (not exported; shortcuts start it as the app),
// which adds a one-time launch token to the link, so the app starts recording or polishing
// without asking. The same link opened by another app has no token and asks first.
const fs = require('node:fs')
const path = require('node:path')
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins')

const SERVICE = 'com.undertone.a11y.UndertoneAccessibilityService'
const TOOLS = 'http://schemas.android.com/tools'
const BLOCKED_PERMISSIONS = ['android.permission.SYSTEM_ALERT_WINDOW']

/** Replaces any request for the blocked permissions with a `tools:node="remove"` entry. Pure, for tests. */
function applyBlockedPermissions(manifest) {
  manifest.manifest.$ = manifest.manifest.$ ?? {}
  manifest.manifest.$['xmlns:tools'] = TOOLS
  const kept = (manifest.manifest['uses-permission'] ?? []).filter((entry) => !BLOCKED_PERMISSIONS.includes(entry.$?.['android:name']))
  for (const name of BLOCKED_PERMISSIONS) kept.push({ $: { 'android:name': name, 'tools:node': 'remove' } })
  manifest.manifest['uses-permission'] = kept
  return manifest
}

/** Adds or drops the `tools:node="remove"` entry for the accessibility service. Pure, for tests. */
function applyBubbleSwitch(manifest, bubble) {
  manifest.manifest.$ = manifest.manifest.$ ?? {}
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest)
  const services = (application.service ?? []).filter((service) => service.$?.['android:name'] !== SERVICE)
  if (!bubble) {
    manifest.manifest.$['xmlns:tools'] = TOOLS
    services.push({ $: { 'android:name': SERVICE, 'tools:node': 'remove' } })
  }
  application.service = services
  return manifest
}

/** Deletes requests for the blocked permissions from a manifest's XML text (the debug manifest). */
function stripBlockedPermissions(xml) {
  let out = xml
  for (const name of BLOCKED_PERMISSIONS) {
    const escaped = name.replace(/\./g, '\\.')
    out = out.replace(new RegExp(`[ \\t]*<uses-permission\\s+android:name="${escaped}"\\s*/>[ \\t]*\\r?\\n?`, 'g'), '')
  }
  return out
}

/** The app shortcuts: id, deep link, short and long label resources, icon. */
const SHORTCUTS = [
  { id: 'dictate', link: 'undertone://dictate', label: 'undertone_shortcut_dictate', icon: 'undertone_ic_mic' },
  { id: 'polish', link: 'undertone://write?source=clipboard&auto=1', label: 'undertone_shortcut_polish', icon: 'undertone_ic_polish' },
  { id: 'meeting', link: 'undertone://meeting', label: 'undertone_shortcut_meeting', icon: 'undertone_ic_meeting' },
]

/** Where the shortcuts go: modules/undertone-activity's trampoline that adds a launch token. */
const TRUSTED_LAUNCH = 'com.undertone.activity.TrustedLaunchActivity'

/** `res/xml/undertone_shortcuts.xml` for [packageName]. Pure, for tests. */
function shortcutsXml(packageName) {
  const escape = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const items = SHORTCUTS.map(
    (shortcut) => `  <shortcut
    android:shortcutId="${shortcut.id}"
    android:enabled="true"
    android:icon="@drawable/${shortcut.icon}"
    android:shortcutShortLabel="@string/${shortcut.label}"
    android:shortcutLongLabel="@string/${shortcut.label}_long">
    <intent
      android:action="android.intent.action.VIEW"
      android:data="${escape(shortcut.link)}"
      android:targetPackage="${escape(packageName)}"
      android:targetClass="${TRUSTED_LAUNCH}" />
  </shortcut>`,
  )
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Written by plugins/withUndertoneAndroid.js at prebuild. -->
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
${items.join('\n')}
</shortcuts>
`
}

/** Points the main activity at the shortcuts XML. Pure, for tests. */
function applyShortcuts(manifest) {
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest)
  const meta = (activity['meta-data'] ?? []).filter((entry) => entry.$?.['android:name'] !== 'android.app.shortcuts')
  meta.push({ $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/undertone_shortcuts' } })
  activity['meta-data'] = meta
  return manifest
}

/** @type {import('expo/config-plugins').ConfigPlugin<{ bubble?: boolean } | undefined>} */
function withUndertoneAndroid(config, options = {}) {
  const bubble = options.bubble !== false
  config = withAndroidManifest(config, (mod) => {
    mod.modResults = applyShortcuts(applyBlockedPermissions(applyBubbleSwitch(mod.modResults, bubble)))
    return mod
  })
  return withDangerousMod(config, [
    'android',
    (mod) => {
      const debugManifest = path.join(mod.modRequest.platformProjectRoot, 'app/src/debug/AndroidManifest.xml')
      if (fs.existsSync(debugManifest)) {
        const xml = fs.readFileSync(debugManifest, 'utf8')
        const stripped = stripBlockedPermissions(xml)
        if (stripped !== xml) fs.writeFileSync(debugManifest, stripped)
      }
      const xmlFolder = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml')
      fs.mkdirSync(xmlFolder, { recursive: true })
      fs.writeFileSync(path.join(xmlFolder, 'undertone_shortcuts.xml'), shortcutsXml(mod.android?.package ?? mod.android?.packageName ?? 'com.undertone.mobile'))
      return mod
    },
  ])
}

module.exports = withUndertoneAndroid
module.exports.applyBubbleSwitch = applyBubbleSwitch
module.exports.applyBlockedPermissions = applyBlockedPermissions
module.exports.stripBlockedPermissions = stripBlockedPermissions
module.exports.BLOCKED_PERMISSIONS = BLOCKED_PERMISSIONS
module.exports.SERVICE = SERVICE
module.exports.applyShortcuts = applyShortcuts
module.exports.shortcutsXml = shortcutsXml
module.exports.SHORTCUTS = SHORTCUTS
module.exports.TRUSTED_LAUNCH = TRUSTED_LAUNCH
