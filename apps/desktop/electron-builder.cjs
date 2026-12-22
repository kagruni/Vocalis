// electron-builder configuration. A script rather than YAML for one reason: in the workspace,
// npm installs Electron at the repository root, where electron-builder does not look for it,
// so its exact version is read here instead.
//
// Self-updates (macOS): the app checks `<VOCALIS_UPDATE_BASE_URL>/mac-updates/stable`, a folder in
// the public object-storage bucket the release workflow uploads to (docs/releasing.md). A build
// made without that variable has no update feed and simply does not update itself. Signing and
// notarization also come from the environment (CSC_LINK, APPLE_API_KEY, …) and are skipped
// without it.

const updateBase = process.env.VOCALIS_UPDATE_BASE_URL?.replace(/\/+$/, '')

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'io.vocalis.desktop',
  productName: 'Vocalis',
  electronVersion: require('electron/package.json').version,
  directories: {
    output: 'release',
    buildResources: 'build',
  },
  files: ['out/**', 'resources/**', 'package.json', '!**/node_modules/uiohook-napi/prebuilds/**'],
  // Native modules cannot be loaded from inside the asar archive.
  asarUnpack: ['**/node_modules/uiohook-napi/build/**'],
  // The stable feed is baked into the app; the beta feed is the folder next to it. Without a base
  // address there is no feed, and no latest-mac.yml is written.
  publish: updateBase ? [{ provider: 'generic', url: `${updateBase}/mac-updates/stable` }] : null,
  mac: {
    category: 'public.app-category.productivity',
    // The zip is what installed copies download to update; the dmg is for first installs. Apple
    // silicon and Intel are separate downloads: the updater picks the file with "arm64" in its name
    // on Apple silicon and the other one on Intel.
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ],
    artifactName: '${productName}-${version}-${arch}.${ext}',
    hardenedRuntime: true,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    extendInfo: {
      NSMicrophoneUsageDescription:
        'Vocalis listens while you hold the dictation shortcut, and during meetings you ask it to take notes for.',
      NSAudioCaptureUsageDescription: 'Vocalis records the other side of a call so it can take notes for the meeting.',
    },
    extraResources: [{ from: 'native/mac-helper/build/vocalis-helper-${arch}', to: 'vocalis-helper' }],
  },
  dmg: { sign: true },
  win: {
    target: 'nsis',
  },
  linux: {
    target: 'AppImage',
    category: 'Utility',
  },
}
