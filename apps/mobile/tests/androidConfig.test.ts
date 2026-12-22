import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DISCLOSURE, DISCLOSURE_VERSION, MIC_PATHS, describeVisibility } from '../src/lib/android/disclosure'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

const a11yManifest = read('modules/undertone-a11y/android/src/main/AndroidManifest.xml')
const a11yService = read('modules/undertone-a11y/android/src/main/res/xml/undertone_accessibility_service.xml')
const imeManifest = read('modules/undertone-ime/android/src/main/AndroidManifest.xml')
const kotlin = (path: string) => read(`modules/undertone-a11y/android/src/main/java/com/undertone/a11y/${path}`)

describe('Android native configuration', () => {
  it('declares the bubble service only behind the system accessibility permission', () => {
    expect(a11yManifest).toMatch(
      /android:name="com\.undertone\.a11y\.UndertoneAccessibilityService"[\s\S]*?android:permission="android\.permission\.BIND_ACCESSIBILITY_SERVICE"/,
    )
    expect(a11yManifest).toContain('android.accessibilityservice.AccessibilityService')
    expect(a11yManifest).toContain('@xml/undertone_accessibility_service')
  })

  it('asks for no more accessibility access than the bubble needs', () => {
    expect(a11yService).toContain('android:isAccessibilityTool="false"')
    expect(a11yService).toContain('android:canRetrieveWindowContent="true"')
    // Screenshots only for "Ask about the screen" (phase 5); no gestures or key filtering.
    expect(a11yService).toContain('android:canTakeScreenshot="true"')
    expect(a11yService).not.toMatch(/canPerformGestures|flagRequestFilterKeyEvents|canRequestFilterKeyEvents/)
    expect(a11yService).not.toContain('typeAllMask')
    expect(a11yService).toContain('@string/undertone_a11y_description')
  })

  it('declares a microphone foreground service and its permissions', () => {
    expect(a11yManifest).toMatch(/DictationForegroundService"[\s\S]*?android:foregroundServiceType="microphone"/)
    for (const permission of ['RECORD_AUDIO', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MICROPHONE', 'POST_NOTIFICATIONS']) {
      expect(a11yManifest).toContain(`android.permission.${permission}`)
    }
    // Never the broad overlay or package permissions; the overlay is an accessibility overlay.
    expect(a11yManifest).not.toMatch(/SYSTEM_ALERT_WINDOW|QUERY_ALL_PACKAGES/)
  })

  it('declares the keyboard behind the input method permission', () => {
    expect(imeManifest).toMatch(/UndertoneKeyboardService"[\s\S]*?android:permission="android\.permission\.BIND_INPUT_METHOD"/)
    expect(imeManifest).toContain('android.view.InputMethod')
    expect(imeManifest).toContain('@xml/undertone_input_method')
  })

  it('removes the accessibility service from builds made with the bubble off', () => {
    const plugin = require(join(root, 'plugins/withUndertoneAndroid.js')) as {
      applyBubbleSwitch(manifest: unknown, bubble: boolean): { manifest: { $: Record<string, string>; application: { service?: { $: Record<string, string> }[] }[] } }
      SERVICE: string
    }
    const manifest = () => ({ manifest: { $: {}, application: [{ $: { 'android:name': '.MainApplication' }, service: [{ $: { 'android:name': 'other' } }] }] } })

    const off = plugin.applyBubbleSwitch(manifest(), false)
    expect(off.manifest.$['xmlns:tools']).toBe('http://schemas.android.com/tools')
    expect(off.manifest.application[0]?.service).toContainEqual({ $: { 'android:name': plugin.SERVICE, 'tools:node': 'remove' } })
    expect(off.manifest.application[0]?.service).toContainEqual({ $: { 'android:name': 'other' } })

    const on = plugin.applyBubbleSwitch(off, true)
    expect(on.manifest.application[0]?.service).toEqual([{ $: { 'android:name': 'other' } }])
    expect(plugin.SERVICE).toBe('com.undertone.a11y.UndertoneAccessibilityService')
  })

  it('removes SYSTEM_ALERT_WINDOW, which the prebuild template asks for, from the app manifest', () => {
    const plugin = require(join(root, 'plugins/withUndertoneAndroid.js')) as {
      applyBlockedPermissions(manifest: unknown): { manifest: { $: Record<string, string>; 'uses-permission': { $: Record<string, string> }[] } }
      BLOCKED_PERMISSIONS: string[]
    }
    const result = plugin.applyBlockedPermissions({
      manifest: {
        $: {},
        'uses-permission': [
          { $: { 'android:name': 'android.permission.INTERNET' } },
          { $: { 'android:name': 'android.permission.SYSTEM_ALERT_WINDOW' } },
        ],
      },
    })
    expect(plugin.BLOCKED_PERMISSIONS).toContain('android.permission.SYSTEM_ALERT_WINDOW')
    expect(result.manifest.$['xmlns:tools']).toBe('http://schemas.android.com/tools')
    expect(result.manifest['uses-permission']).toEqual([
      { $: { 'android:name': 'android.permission.INTERNET' } },
      { $: { 'android:name': 'android.permission.SYSTEM_ALERT_WINDOW', 'tools:node': 'remove' } },
    ])
    // Running twice (prebuild without --clean) keeps a single entry.
    expect(plugin.applyBlockedPermissions(result).manifest['uses-permission']).toHaveLength(2)
  })

  it('deletes the request from the template debug manifest too, so debug builds match release', () => {
    const plugin = require(join(root, 'plugins/withUndertoneAndroid.js')) as { stripBlockedPermissions(xml: string): string }
    const debug = [
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android"',
      '    xmlns:tools="http://schemas.android.com/tools">',
      '',
      '    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW"/>',
      '',
      '    <application android:usesCleartextTraffic="true" tools:targetApi="28" />',
      '</manifest>',
      '',
    ].join('\n')
    const stripped = plugin.stripBlockedPermissions(debug)
    expect(stripped).not.toContain('SYSTEM_ALERT_WINDOW')
    expect(stripped).toContain('<application android:usesCleartextTraffic="true"')
    expect(plugin.stripBlockedPermissions(stripped)).toBe(stripped)
  })

  it('keeps the disclosure version and the headless task name in step with the Kotlin side', () => {
    expect(kotlin('BubbleConfig.kt')).toContain(`const val DISCLOSURE_VERSION = ${DISCLOSURE_VERSION}`)
    expect(kotlin('DictationBridge.kt')).toContain('const val TASK = "UndertoneDictation"')
    // The request fields the JavaScript parses (src/lib/android/externalDictation.ts).
    expect(kotlin('DictationBridge.kt')).toContain('putBoolean("incognito", request.incognito)')
    expect(kotlin('DictationBridge.kt')).not.toMatch(/textAfterCursor|selectedText/)
    expect(read('src/lib/android/headless.ts')).toContain("DICTATION_TASK = 'UndertoneDictation'")
  })

  it('names the mic paths the Kotlin policy knows', () => {
    const policy = kotlin('logic/MicPathPolicy.kt')
    for (const path of MIC_PATHS) {
      if (path.value !== 'auto') expect(policy).toContain(`("${path.value}")`)
    }
  })
})

describe('prominent disclosure', () => {
  it('says what is read, why, where it goes, that it never acts alone, and how to say no', () => {
    const text = JSON.stringify(DISCLOSURE).toLowerCase()
    for (const phrase of ['accessibility service api', 'password', 'cursor', 'speech-to-text', 'cleanup model', 'no server', 'never taps', 'turn the bubble off', 'keyboard']) {
      expect(text).toContain(phrase)
    }
    expect(DISCLOSURE.agree).toMatch(/agree/i)
    expect(DISCLOSURE.decline).toBeTruthy()
  })

  it('explains every visibility state', () => {
    for (const state of ['SERVICE_OFF', 'SHOW', 'SHOW_BUSY', 'HIDDEN_NO_FIELD', 'HIDDEN_SECRET_FIELD', 'HIDDEN_NUMERIC_FIELD', 'HIDDEN_APP_ON_LIST', 'HIDDEN_OWN_APP', 'HIDDEN_KEYBOARD_CLOSED', 'HIDDEN_TURNED_OFF', 'HIDDEN_NO_CONSENT']) {
      expect(describeVisibility(state)).not.toBe('Ready.')
      expect(kotlin('logic/FieldClassifier.kt').includes(state) || state === 'SERVICE_OFF').toBe(true)
    }
  })
})

describe('other ways in on Android (phase 5)', () => {
  const activityManifest = read('modules/undertone-activity/android/src/main/AndroidManifest.xml')
  const strings = read('modules/undertone-activity/android/src/main/res/values/strings.xml')

  it('declares the tiles behind the Quick Settings permission and the widget as a non-exported receiver', () => {
    for (const tile of ['DictateTileService', 'MeetingTileService']) {
      expect(activityManifest).toMatch(new RegExp(`${tile}"[\\s\\S]*?android:permission="android\\.permission\\.BIND_QUICK_SETTINGS_TILE"`))
    }
    expect(activityManifest).toMatch(/UndertoneWidgetProvider"\s+android:exported="false"/)
    expect(activityManifest).toContain('@xml/undertone_widget_info')
  })

  it('offers two share targets and asks for no new permissions', () => {
    expect(activityManifest).toMatch(/SharePolish"[\s\S]*?android\.intent\.action\.SEND[\s\S]*?text\/plain/)
    expect(activityManifest).toMatch(/ShareAsk"[\s\S]*?image\/\*/)
    expect(activityManifest).toMatch(/ShareReceiverActivity"\s+android:exported="false"/)
    expect(activityManifest).not.toContain('uses-permission')
  })

  it('writes the app shortcuts for the configured package and points the main activity at them', () => {
    const plugin = require(join(root, 'plugins/withUndertoneAndroid.js')) as {
      shortcutsXml(packageName: string): string
      applyShortcuts(manifest: unknown): { manifest: { application: { activity: { 'meta-data'?: { $: Record<string, string> }[] }[] }[] } }
      SHORTCUTS: { id: string; link: string; label: string }[]
    }
    const xml = plugin.shortcutsXml('com.example.app')
    expect(xml).toContain('android:targetPackage="com.example.app"')
    // Through the trampoline that adds a one-time launch token (not exported; see Launch.kt).
    expect(xml).toContain('android:targetClass="com.undertone.activity.TrustedLaunchActivity"')
    expect(read('modules/undertone-activity/android/src/main/java/com/undertone/activity/Launch.kt')).toContain('class TrustedLaunchActivity')
    expect(activityManifest).toMatch(/android:name="com\.undertone\.activity\.TrustedLaunchActivity"\s+android:exported="false"/)
    expect(xml).toContain('android:icon="@drawable/undertone_ic_polish"')
    expect(xml).toContain('android:data="undertone://write?source=clipboard&amp;auto=1"')
    for (const shortcut of plugin.SHORTCUTS) {
      expect(strings).toContain(`name="${shortcut.label}"`)
      expect(strings).toContain(`name="${shortcut.label}_long"`)
    }
    const manifest = {
      manifest: {
        $: {},
        application: [
          {
            $: { 'android:name': '.MainApplication' },
            activity: [{ $: { 'android:name': '.MainActivity' }, 'intent-filter': [{ action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }], category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }] }] }],
          },
        ],
      },
    }
    const once = plugin.applyShortcuts(manifest)
    const twice = plugin.applyShortcuts(once)
    expect(twice.manifest.application[0]?.activity[0]?.['meta-data']).toEqual([{ $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/undertone_shortcuts' } }])
  })

  it('sends the new request fields the JavaScript reads', () => {
    for (const field of ['mode', 'selection', 'text', 'promptId', 'imageBase64']) {
      expect(kotlin('DictationBridge.kt')).toContain(`putString("${field}", request.${field})`)
    }
  })
})
