import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KeyboardLinks, SCHEMA_VERSION, SharedFiles, SharedKeychain, SharedNotifications } from '../src/lib/keyboard/contract'
import { LEFTOVER_WARNING } from '../src/lib/keyboard/pendingQueue'
import { staleCopies } from '../scripts/sync-native-kit.mjs'

// The app (TypeScript), the keyboard and the session (Swift) agree on file names, notification
// names, links and Keychain items only by convention. These tests hold the two sides together,
// along with the native configuration the keyboard depends on.

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const swiftContract = readFileSync(join(root, 'native/UndertoneKit/Sources/UndertoneKit/SharedContract.swift'), 'utf8')
const identity = require(join(root, 'identity.js')) as { bundleId: string; appGroup: string; keychainGroup: string }

/** `static let name = "value"` (or a number) inside `enum <scope> { … }`, or at the top level of SharedContract. */
function swiftConstants(scope: string | null): Record<string, string> {
  let body = swiftContract
  if (scope) {
    const start = swiftContract.indexOf(`enum ${scope} {`)
    expect(start).toBeGreaterThan(-1)
    body = swiftContract.slice(start, swiftContract.indexOf('\n  }', start))
  } else {
    body = swiftContract.replace(/\n  public enum [\s\S]*?\n  }/g, '')
  }
  return Object.fromEntries([...body.matchAll(/static let (\w+) = "?([^"\n]+)"?/g)].map((match) => [match[1], match[2]]))
}

describe('the app–keyboard contract', () => {
  it('names the same files on both sides', () => {
    const swift = swiftConstants(null)
    expect(swift.snapshotFile).toBe(SharedFiles.snapshot)
    expect(swift.keyboardStatusFile).toBe(SharedFiles.keyboardStatus)
    expect(swift.pendingDirectory).toBe(SharedFiles.pendingDirectory)
    expect(swift.captureDirectory).toBe(SharedFiles.captureDirectory)
    expect(swift.sessionAudioDirectory).toBe(SharedFiles.sessionAudioDirectory)
    expect(swift.handoffRequestFile).toBe(SharedFiles.handoffRequest)
    expect(swift.handoffResultFile).toBe(SharedFiles.handoffResult)
    expect(Number(swift.schemaVersion)).toBe(SCHEMA_VERSION)
  })

  it('posts and observes the same Darwin notifications', () => {
    expect(swiftConstants('Notification')).toEqual(SharedNotifications)
    for (const name of Object.values(SharedNotifications)) expect(name.startsWith(`${identity.bundleId}.`)).toBe(true)
  })

  it('opens links the app routes', () => {
    expect(swiftConstants('Link')).toEqual(KeyboardLinks)
    for (const link of Object.values(KeyboardLinks)) {
      const path = link.replace('undertone://', '')
      expect(existsSync(join(root, 'src/app', `${path}.tsx`)), `${path} has a screen`).toBe(true)
    }
  })

  it('reads keys from the same Keychain items', () => {
    const swift = swiftConstants('Keychain')
    expect(swift.service).toBe(SharedKeychain.service)
    expect(swift.transcriptionAccount).toBe(SharedKeychain.accounts.transcription)
    expect(swift.cleanupAccount).toBe(SharedKeychain.accounts.cleanup)
  })

  it('compiles the same UndertoneKit in the keyboard and the app', () => {
    expect(staleCopies()).toEqual([])
  })
})

describe('keyboard native configuration', () => {
  const plist = readFileSync(join(root, 'targets/ios/keyboard/Info.plist'), 'utf8')

  it('declares what a dictation keyboard needs', () => {
    expect(plist).toMatch(/<key>RequestsOpenAccess<\/key>\s*<true\/>/)
    expect(plist).toMatch(/<key>PrimaryLanguage<\/key>\s*<string>en-US<\/string>/)
    expect(plist).toMatch(/<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]+<\/string>/)
    expect(plist).toMatch(/<key>NSSpeechRecognitionUsageDescription<\/key>\s*<string>[^<]+<\/string>/)
    expect(plist).toContain('$(PRODUCT_MODULE_NAME).KeyboardViewController')
    // Extensions cannot run in the background; only the app declares background audio.
    expect(plist).not.toContain('UIBackgroundModes')
  })

  it('ships a privacy manifest with the keyboard', () => {
    const manifest = readFileSync(join(root, 'targets/ios/keyboard/PrivacyInfo.xcprivacy'), 'utf8')
    expect(manifest).toMatch(/<key>NSPrivacyTracking<\/key>\s*<false\/>/)
    // App Group defaults only (1C8F.1); the keyboard reads no system defaults (CA92.1 would be wrong).
    expect(manifest).toMatch(/NSPrivacyAccessedAPICategoryUserDefaults<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>\s*<string>1C8F\.1<\/string>\s*<\/array>/)
    expect(manifest).not.toContain('CA92.1')
    expect(manifest).toMatch(/NSPrivacyAccessedAPICategoryFileTimestamp<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>\s*<string>C617\.1<\/string>/)
    expect(manifest).toContain('NSPrivacyAccessedAPICategorySystemBootTime')
  })

  it('reads no undocumented system settings', () => {
    // Lockdown Mode and the list of added keyboards have no public API; reading the system's
    // private defaults keys for them is not allowed (App Review 2.5.1).
    const sources = [
      'targets/ios/keyboard/KeyboardController.swift',
      'modules/undertone-shared/ios/UndertoneSharedModule.swift',
      'modules/undertone-session/ios/SessionHost.swift',
    ].map((path) => readFileSync(join(root, path), 'utf8'))
    for (const source of sources) {
      expect(source).not.toContain('LDMGlobalEnabled')
      expect(source).not.toContain('AppleKeyboards')
    }
  })

  it('gives the app a privacy manifest with the reasons it needs', async () => {
    const { default: appConfig } = await import('../app.config')
    const manifest = appConfig({ config: {} } as Parameters<typeof appConfig>[0]).ios?.privacyManifests
    expect(manifest?.NSPrivacyTracking).toBe(false)
    const reasons = Object.fromEntries((manifest?.NSPrivacyAccessedAPITypes ?? []).map((entry) => [entry.NSPrivacyAccessedAPIType, entry.NSPrivacyAccessedAPITypeReasons]))
    expect(reasons).toEqual({
      NSPrivacyAccessedAPICategoryUserDefaults: ['CA92.1'],
      NSPrivacyAccessedAPICategoryFileTimestamp: ['C617.1'],
      NSPrivacyAccessedAPICategorySystemBootTime: ['35F9.1'],
    })
  })

  it('says the same thing about leftover recordings on both sides', () => {
    const swift = readFileSync(join(root, 'native/UndertoneKit/Sources/UndertoneKit/OrphanedAudio.swift'), 'utf8')
    expect(swift).toContain(`static let message = "${LEFTOVER_WARNING}"`)
  })

  it('links the frameworks the keyboard uses', () => {
    const target = require(join(root, 'targets/ios/keyboard/expo-target.config.js'))({}) as { frameworks: string[] }
    expect(target.frameworks).toEqual(expect.arrayContaining(['WebKit', 'JavaScriptCore', 'Network', 'Speech', 'AVFoundation']))
  })

  it('registers the session module and its app delegate subscriber', () => {
    const session = JSON.parse(readFileSync(join(root, 'modules/undertone-session/expo-module.config.json'), 'utf8')) as {
      platforms: string[]
      apple: { modules: string[]; appDelegateSubscribers: string[] }
    }
    expect(session.platforms).toEqual(['apple'])
    for (const name of [...session.apple.modules, ...session.apple.appDelegateSubscribers]) {
      const swift = readFileSync(join(root, `modules/undertone-session/ios/${name}.swift`), 'utf8')
      expect(swift).toContain(`public class ${name}:`)
    }
    const shared = JSON.parse(readFileSync(join(root, 'modules/undertone-shared/expo-module.config.json'), 'utf8')) as { apple: { modules: string[] } }
    for (const name of shared.apple.modules) {
      expect(readFileSync(join(root, `modules/undertone-shared/ios/${name}.swift`), 'utf8')).toContain(`public class ${name}:`)
    }
    expect(readFileSync(join(root, 'modules/undertone-session/ios/UndertoneSession.podspec'), 'utf8')).toContain("s.dependency 'UndertoneShared'")
  })

  it('gives the app background audio and the speech-recognition string', async () => {
    const plugin = require(join(root, 'plugins/withUndertoneKeyboard.js')) as (config: object) => {
      mods: { ios: { infoPlist: (config: object) => Promise<{ modResults: Record<string, unknown> }> } }
    }
    const config = plugin({ name: 'Undertone', slug: 'undertone' })
    const result = await config.mods.ios.infoPlist({
      name: 'Undertone',
      slug: 'undertone',
      modResults: { UIBackgroundModes: ['remote-notification'] },
      modRequest: { platform: 'ios', projectRoot: root, platformProjectRoot: join(root, 'ios'), modName: 'infoPlist', introspect: true },
    })
    expect(result.modResults.UIBackgroundModes).toEqual(['remote-notification', 'audio'])
    expect(result.modResults.NSSpeechRecognitionUsageDescription).toEqual(expect.any(String))
  })

  it('lets a build switch engine A off without code changes', async () => {
    const { default: appConfig } = await import('../app.config')
    const engineA = (value: string | undefined): unknown => {
      const previous = process.env.UNDERTONE_KEYBOARD_ENGINE_A
      if (value === undefined) delete process.env.UNDERTONE_KEYBOARD_ENGINE_A
      else process.env.UNDERTONE_KEYBOARD_ENGINE_A = value
      try {
        const extra = appConfig({ config: {} } as Parameters<typeof appConfig>[0]).extra as { keyboard: { inKeyboardCapture: boolean } }
        return extra.keyboard.inKeyboardCapture
      } finally {
        if (previous === undefined) delete process.env.UNDERTONE_KEYBOARD_ENGINE_A
        else process.env.UNDERTONE_KEYBOARD_ENGINE_A = previous
      }
    }
    expect(engineA(undefined)).toBe(true)
    expect(engineA('off')).toBe(false)
  })
})
