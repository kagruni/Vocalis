// What the iOS keyboard (targets/ios/keyboard) needs from prebuild, beyond what
// @bacons/apple-targets does with that folder:
// - the core bundle: @undertone/core for the keyboard's JavaScriptCore context, built from
//   core-bundle/ into the target's Resources folder (Xcode picks up everything in the folder),
//   and copied into the share extension's, which runs the same bundle;
// - UndertoneKit's sources copied into the keyboard target and the undertone-shared module;
// - in the app: background audio for keyboard sessions (engine B, and later meeting recording)
//   and the speech-recognition purpose string for live partial text.
const { withDangerousMod, withInfoPlist } = require('expo/config-plugins')
const { copyFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

const ROOT = join(__dirname, '..')

/** `list` with `item` added once. */
function withItem(list, item) {
  const items = Array.isArray(list) ? list : []
  return items.includes(item) ? items : [...items, item]
}

/** @type {import('expo/config-plugins').ConfigPlugin} */
module.exports = function withUndertoneKeyboard(config) {
  config = withInfoPlist(config, (mod) => {
    // Engine B keeps the microphone open in the background while a session the user started is
    // ready. Only the app gets this; extensions cannot run in the background.
    mod.modResults.UIBackgroundModes = withItem(mod.modResults.UIBackgroundModes, 'audio')
    mod.modResults.NSSpeechRecognitionUsageDescription =
      mod.modResults.NSSpeechRecognitionUsageDescription ??
      'Undertone shows what you are saying while you dictate, using speech recognition on this iPhone.'
    return mod
  })

  return withDangerousMod(config, [
    'ios',
    async (mod) => {
      const kit = await import(pathToFileURL(join(ROOT, 'scripts/sync-native-kit.mjs')).href)
      if (kit.staleCopies().length > 0) {
        console.warn('» UndertoneKit copies were out of date; run `npm run sync-kit` and commit the result.')
      }
      const { buildCoreBundle } = await import(pathToFileURL(join(ROOT, 'core-bundle/build.mjs')).href)
      const { output, bytes } = await buildCoreBundle()
      console.log(`» Keyboard core bundle: ${output.replace(`${ROOT}/`, '')} (${(bytes / 1024).toFixed(1)} KB)`)
      const shareResources = join(ROOT, 'targets/ios/share/Resources')
      mkdirSync(shareResources, { recursive: true })
      copyFileSync(output, join(shareResources, 'undertone-core.js'))
      return mod
    },
  ])
}
