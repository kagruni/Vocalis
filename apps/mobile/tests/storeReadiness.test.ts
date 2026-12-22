import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Store paperwork and release configuration that can be checked without a Mac or a phone.

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

function swift(dir: string): string {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return [swift(path)]
      return entry.name.endsWith('.swift') ? [read(path)] : []
    })
    .join('\n')
}

/** Required-reason API categories and the calls that need them. */
const REQUIRED_REASON_APIS: Record<string, RegExp> = {
  UserDefaults: /\bUserDefaults\b/,
  FileTimestamp: /modificationDate|creationDate|contentModificationDate|\.attributesOfItem|getattrlist|\bstat\(/,
  SystemBootTime: /systemUptime|mach_absolute_time/,
  DiskSpace: /volumeAvailableCapacity|systemFreeSize|systemSize|statfs/,
  ActiveKeyboards: /activeInputModes/,
}

describe('privacy manifests', () => {
  const targets = readdirSync(join(root, 'targets/ios'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)

  it('come with every extension', () => {
    expect(targets.sort()).toEqual(['keyboard', 'share', 'widgets'])
    for (const target of targets) expect(read(`targets/ios/${target}/PrivacyInfo.xcprivacy`)).toMatch(/<key>NSPrivacyTracking<\/key>\s*<false\/>/)
  })

  it.each(['keyboard', 'share', 'widgets'])('list exactly the required-reason APIs the %s extension calls', (target) => {
    const code = swift(`targets/ios/${target}`)
    const manifest = read(`targets/ios/${target}/PrivacyInfo.xcprivacy`)
    for (const [category, calls] of Object.entries(REQUIRED_REASON_APIS)) {
      expect({ category, declared: manifest.includes(`NSPrivacyAccessedAPICategory${category}`) }).toEqual({ category, declared: calls.test(code) })
    }
  })

  it('declare nothing collected and no tracking domains', () => {
    for (const target of targets) {
      const manifest = read(`targets/ios/${target}/PrivacyInfo.xcprivacy`)
      expect(manifest).toMatch(/<key>NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/)
      expect(manifest).toMatch(/<key>NSPrivacyTrackingDomains<\/key>\s*<array\/>/)
    }
  })
})

describe('native strings', () => {
  it('are up to date with the Swift sources', () => {
    // Throws (exit 1) when a Localizable.strings file is stale.
    execFileSync(process.execPath, [join(root, 'scripts/native-strings.mjs'), '--check'], { stdio: 'pipe' })
  })

  it('cover every Android string the Kotlin views use', () => {
    for (const module of ['undertone-a11y', 'undertone-ime', 'undertone-activity', 'undertone-meeting']) {
      const resources = read(`modules/${module}/android/src/main/res/values/strings.xml`)
      const kotlinDir = `modules/${module}/android/src/main/java`
      const kotlin = execFileSync('grep', ['-rhoE', 'R\\.string\\.[a-z_]+', join(root, kotlinDir)], { encoding: 'utf8' }).split('\n').filter(Boolean)
      for (const name of new Set(kotlin.map((use) => use.slice('R.string.'.length)))) {
        // Strings of another module (the keyboard uses the bubble's engine) live there.
        const anywhere = ['undertone-a11y', 'undertone-ime', 'undertone-activity', 'undertone-meeting'].some((other) =>
          read(`modules/${other}/android/src/main/res/values/strings.xml`).includes(`name="${name}"`),
        )
        expect({ module, name, found: resources.includes(`name="${name}"`) || anywhere }).toEqual({ module, name, found: true })
      }
    }
  })
})

describe('release configuration', () => {
  const plugin = require(join(root, 'plugins/withUndertoneRelease.js')) as { applyReleaseSigning(contents: string): string }

  it('signs Android releases with an upload key from the environment, once', () => {
    const once = plugin.applyReleaseSigning('android {\n}\n')
    expect(once).toContain("undertoneSigning('UNDERTONE_UPLOAD_STORE_FILE')")
    expect(once).toContain('signingConfigs.upload')
    expect(once).toContain('throw new GradleException')
    expect(plugin.applyReleaseSigning(once)).toBe(once)
  })

  it('commits no keystore or signing secret', () => {
    const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n')
    expect(files.filter((file) => /\.(jks|keystore|p12|p8|mobileprovision)$/.test(file))).toEqual([])
  })

  it('takes the build number from UNDERTONE_BUILD_NUMBER', () => {
    const output = execFileSync(
      process.execPath,
      ['-e', "const { getConfig } = require('expo/config'); const { exp } = getConfig(process.cwd(), { skipSDKVersionRequirement: true }); console.log(JSON.stringify([exp.ios.buildNumber, exp.android.versionCode]))"],
      { cwd: root, encoding: 'utf8', env: { ...process.env, UNDERTONE_BUILD_NUMBER: '42' }, stdio: ['ignore', 'pipe', 'ignore'] },
    )
    expect(JSON.parse(output.trim().split('\n').pop()!)).toEqual(['42', 42])
  })
})
