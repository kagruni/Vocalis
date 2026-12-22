// Sets up what the app shares with its extensions: the App Group container and the Keychain
// group for API keys. The keyboard target declares the same two in
// targets/ios/keyboard/expo-target.config.js. Both come from identity.js.
const { withEntitlementsPlist, withInfoPlist } = require('expo/config-plugins')
const identity = require('../identity')

const APP_GROUPS = 'com.apple.security.application-groups'
const KEYCHAIN_GROUPS = 'keychain-access-groups'

/** `first` goes to the front, everything else keeps its order, nothing appears twice. */
function withFirst(list, first) {
  return [first, ...(Array.isArray(list) ? list : []).filter((item) => item !== first)]
}

/** @type {import('expo/config-plugins').ConfigPlugin} */
module.exports = function withUndertoneShared(config) {
  // Mirrored into the keyboard target by @bacons/apple-targets when it reads ios.entitlements.
  config.ios = config.ios ?? {}
  config.ios.entitlements = {
    ...config.ios.entitlements,
    [APP_GROUPS]: withFirst(config.ios.entitlements?.[APP_GROUPS], identity.appGroup),
    // First in the list, so the Keychain items expo-secure-store saves without naming a group
    // land in the shared group, where the keyboard can read them.
    [KEYCHAIN_GROUPS]: withFirst(config.ios.entitlements?.[KEYCHAIN_GROUPS], identity.keychainGroup),
  }

  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults[APP_GROUPS] = withFirst(mod.modResults[APP_GROUPS], identity.appGroup)
    mod.modResults[KEYCHAIN_GROUPS] = withFirst(mod.modResults[KEYCHAIN_GROUPS], identity.keychainGroup)
    return mod
  })

  return withInfoPlist(config, (mod) => {
    mod.modResults.UndertoneAppGroup = identity.appGroup
    mod.modResults.UndertoneKeychainGroup = identity.keychainGroup
    return mod
  })
}
