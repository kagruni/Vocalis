// Undertone's share extension, added at prebuild by @bacons/apple-targets:
// "Polish this" rewrites shared text with a saved prompt and copies it; "Ask about this"
// answers a typed question about a shared picture (a screenshot) or text. It runs the same core
// bundle as the keyboard (Core/CoreRuntime.swift, a copy of the keyboard's; Resources/
// undertone-core.js, built at prebuild by plugins/withUndertoneKeyboard.js) and reads the
// keyboard snapshot and the shared API keys. Kit/ is a copy of native/UndertoneKit.
const identity = require('../../../identity')

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = () => ({
  type: 'share',
  name: 'UndertoneShare',
  displayName: identity.name,
  bundleIdentifier: identity.shareBundleId,
  deploymentTarget: '18.0',
  frameworks: ['JavaScriptCore', 'UniformTypeIdentifiers', 'SwiftUI'],
  entitlements: {
    // Settings (the keyboard snapshot) and History's pending queue.
    'com.apple.security.application-groups': [identity.appGroup],
    // The cleanup model's API key, which the app saves there.
    'keychain-access-groups': [identity.keychainGroup],
  },
})
