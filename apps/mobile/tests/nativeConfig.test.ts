import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const identity = require(join(root, 'identity.js')) as {
  bundleId: string
  appGroup: string
  keychainGroup: string
  keyboardBundleId: string
}

describe('native configuration', () => {
  it('gives the keyboard the same App Group and Keychain group as the app', () => {
    const target = require(join(root, 'targets/ios/keyboard/expo-target.config.js'))({})
    expect(target).toMatchObject({ type: 'keyboard', bundleIdentifier: identity.keyboardBundleId })
    expect(target.entitlements['com.apple.security.application-groups']).toEqual([identity.appGroup])
    expect(target.entitlements['keychain-access-groups']).toEqual([identity.keychainGroup])
    expect(identity.keyboardBundleId.startsWith(`${identity.bundleId}.`)).toBe(true)
  })

  it("keeps the keyboard's Info.plist in step with identity.js", () => {
    const plist = readFileSync(join(root, 'targets/ios/keyboard/Info.plist'), 'utf8')
    expect(plist).toContain(`<string>${identity.appGroup}</string>`)
    expect(plist).toContain(`<string>${identity.keychainGroup}</string>`)
    expect(plist).toMatch(/<key>RequestsOpenAccess<\/key>\s*<true\/>/)
    expect(plist).toContain('com.apple.keyboard-service')
  })

  it('puts the shared Keychain group first in the app entitlements', () => {
    const plugin = require(join(root, 'plugins/withUndertoneShared.js'))
    const config = plugin({
      name: 'Undertone',
      slug: 'undertone',
      ios: { entitlements: { 'keychain-access-groups': ['$(AppIdentifierPrefix)other'] } },
    })
    expect(config.ios.entitlements['keychain-access-groups']).toEqual([identity.keychainGroup, '$(AppIdentifierPrefix)other'])
    expect(config.ios.entitlements['com.apple.security.application-groups']).toEqual([identity.appGroup])
    // Loading Expo's config-plugin tooling for the first time is slow on a busy machine.
  }, 30_000)
})

describe('other ways in on iOS (phase 5)', () => {
  const ids = identity as typeof identity & { widgetsBundleId: string; shareBundleId: string }
  const read = (path: string) => readFileSync(join(root, path), 'utf8')

  it('gives the widgets only the App Group, and the share extension the App Group and the key group', () => {
    const widgets = require(join(root, 'targets/ios/widgets/expo-target.config.js'))({})
    expect(widgets).toMatchObject({ type: 'widget', bundleIdentifier: ids.widgetsBundleId })
    expect(widgets.entitlements).toEqual({ 'com.apple.security.application-groups': [identity.appGroup] })
    const share = require(join(root, 'targets/ios/share/expo-target.config.js'))({})
    expect(share).toMatchObject({ type: 'share', bundleIdentifier: ids.shareBundleId })
    expect(share.entitlements['com.apple.security.application-groups']).toEqual([identity.appGroup])
    expect(share.entitlements['keychain-access-groups']).toEqual([identity.keychainGroup])
    for (const id of [ids.widgetsBundleId, ids.shareBundleId]) expect(id.startsWith(`${identity.bundleId}.`)).toBe(true)
  })

  it('keeps the new targets’ Info.plists in step with identity.js and asks for no usage strings', () => {
    for (const target of ['widgets', 'share']) {
      const plist = read(`targets/ios/${target}/Info.plist`)
      expect(plist).toContain(`<string>${identity.appGroup}</string>`)
      // They never record: no microphone or speech-recognition purpose strings.
      expect(plist).not.toMatch(/NSMicrophoneUsageDescription|NSSpeechRecognitionUsageDescription/)
    }
    const share = read('targets/ios/share/Info.plist')
    expect(share).toContain(`<string>${identity.keychainGroup}</string>`)
    expect(share).toContain('com.apple.share-services')
    expect(share).toMatch(/NSExtensionActivationSupportsImageWithMaxCount<\/key>\s*<integer>1<\/integer>/)
    expect(read('targets/ios/widgets/Info.plist')).toContain('com.apple.widgetkit-extension')
  })

  it('ships a privacy manifest with each new target, tracking and collecting nothing', () => {
    for (const target of ['widgets', 'share']) {
      const manifest = read(`targets/ios/${target}/PrivacyInfo.xcprivacy`)
      expect(manifest).toMatch(/<key>NSPrivacyTracking<\/key>\s*<false\/>/)
      expect(manifest).toMatch(/<key>NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/)
      expect(manifest).toContain('NSPrivacyAccessedAPICategoryFileTimestamp')
    }
  })

  it('leaves speech recognition out of the extensions that never record', async () => {
    const { KIT_COPIES } = (await import('../scripts/sync-native-kit.mjs')) as { KIT_COPIES: { directory: string; exclude: string[] }[] }
    for (const copy of KIT_COPIES.filter(({ directory }) => /targets\/ios\/(share|widgets)\//.test(`${directory}/`))) {
      expect(copy.exclude).toContain('PartialSpeech.swift')
    }
    expect(KIT_COPIES).toHaveLength(4)
  })

  it('adds the App Intents to the app and turns Live Activities on', async () => {
    const plugin = require(join(root, 'plugins/withUndertoneAppIntents.js')) as { intentSources(): [string, string][] }
    const names = plugin.intentSources().map(([, name]) => name)
    expect(names).toEqual(expect.arrayContaining(['UndertoneAppShortcuts.swift', 'UndertoneIntents.swift']))
    const shortcuts = read('native/AppIntents/UndertoneAppShortcuts.swift')
    for (const intent of ['DictateIntent', 'DictateAndTranslateIntent', 'PolishClipboardIntent', 'StartMeetingIntent', 'StopRecordingIntent']) {
      expect(shortcuts).toContain(`intent: ${intent}()`)
    }
    const { default: makeConfig } = await import('../app.config')
    const config = makeConfig({ config: {} } as never)
    expect(config.plugins).toContain('./plugins/withUndertoneAppIntents')
  })

  it('uses deep links the app routes for every way in', () => {
    const shared = read('targets/ios/widgets/Shared/UndertoneIntents.swift')
    for (const route of ['dictate', 'meeting', 'history', 'write']) {
      expect(shared).toContain(`undertone://${route}`)
      const screen = { history: '(tabs)/history', meeting: 'meeting/index' }[route] ?? route
      expect(read(`src/app/${screen}.tsx`).length).toBeGreaterThan(0)
    }
  })

  it('draws the same Live Activity type the app starts', () => {
    const original = read('modules/undertone-activity/ios/UndertoneRecordingAttributes.swift')
    expect(read('targets/ios/widgets/Shared/UndertoneRecordingAttributes.swift')).toContain(original)
    expect(read('modules/undertone-session/ios/UndertoneSession.podspec')).toContain("s.dependency 'UndertoneActivity'")
  })
})
