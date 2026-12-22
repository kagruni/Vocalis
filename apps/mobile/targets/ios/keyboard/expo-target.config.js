// The Undertone keyboard, an iOS keyboard extension added at prebuild by @bacons/apple-targets.
// Everything in this folder becomes part of the target (Xcode's synchronized folders): the Swift
// sources, Kit/ (a copy of native/UndertoneKit, see scripts/sync-native-kit.mjs), and
// Resources/undertone-core.js, which plugins/withUndertoneKeyboard.js builds at prebuild from
// core-bundle/.
const identity = require('../../../identity')

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = () => ({
  type: 'keyboard',
  name: 'UndertoneKeyboard',
  displayName: identity.name,
  bundleIdentifier: identity.keyboardBundleId,
  deploymentTarget: '18.0',
  // Engine A's web view, the core bundle's JavaScriptCore context, the processor's network
  // monitor, on-device partial text and the microphone permission check.
  frameworks: ['WebKit', 'JavaScriptCore', 'Network', 'Speech', 'AVFoundation'],
  entitlements: {
    // Settings, the database and the pending-dictation queue are shared through this container.
    'com.apple.security.application-groups': [identity.appGroup],
    // API keys: the app writes them, the keyboard reads them. First in the list, so it is also
    // the default group for anything the keyboard stores.
    'keychain-access-groups': [identity.keychainGroup],
  },
})
