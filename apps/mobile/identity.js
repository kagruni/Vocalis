// Who the app is, in one place: the app config, the config plugins and the keyboard target all
// read this file. These are placeholders until the Apple team and Play account are settled.

/** iOS bundle identifier and Android application id. */
const bundleId = 'com.undertone.mobile'

module.exports = {
  name: 'Undertone',
  bundleId,
  /** Shared container for settings, the database and the keyboard's pending queue. */
  appGroup: `group.${bundleId}`,
  /**
   * Keychain group the app and keyboard both read API keys from. Listed first in both targets'
   * `keychain-access-groups`, so it is also where items saved without an explicit group land.
   * The `$(AppIdentifierPrefix)` is the team ID; Xcode fills it in at signing.
   */
  keychainGroupSuffix: `${bundleId}.shared`,
  keychainGroup: `$(AppIdentifierPrefix)${bundleId}.shared`,
  keyboardBundleId: `${bundleId}.keyboard`,
  /** Widgets, Control Center controls and the recording Live Activity. */
  widgetsBundleId: `${bundleId}.widgets`,
  /** The share extension: Polish this, Ask about this. */
  shareBundleId: `${bundleId}.share`,
  /** Deep links: undertone://… */
  scheme: 'undertone',
  /** Set to the Apple Developer team ID to sign; prebuild warns while it is empty. */
  appleTeamId: process.env.UNDERTONE_APPLE_TEAM_ID || undefined,
}
