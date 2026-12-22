// The update feed's layout in the bucket, and the rewriting that lets one immutable copy of each
// release serve every channel. Kept free of I/O so the tests can check it.
//
//   mac-updates/
//     releases/<version>/   every file of a release (zips, dmgs, blockmaps, its latest-mac.yml); never changed
//     beta/latest-mac.yml   what beta copies of the app read
//     stable/latest-mac.yml what everyone else reads
//     stable/policy.json    optional: { "minimumVersion": "x.y.z" } forces older copies to update
//     installers/           Vocalis-latest-arm64.dmg and Vocalis-latest-x64.dmg, for the website

export const ROOT = 'mac-updates'
export const CHANNELS = ['beta', 'stable']

export const releaseKey = (version, file) => `${ROOT}/releases/${version}/${file}`
export const channelKey = (channel, file) => `${ROOT}/${channel}/${file}`
export const installerKey = (arch) => `${ROOT}/installers/Vocalis-latest-${arch}.dmg`

/**
 * Turns a release's own latest-mac.yml (which names its files bare, as they sit next to it) into
 * a channel's: each file is pointed at `../releases/<version>/`. The updater resolves those against
 * the channel folder, and finds the previous version's blockmap by swapping the version number in
 * the same path, which `releases/<old version>/` satisfies.
 */
export function channelFeed(yml, version) {
  if (versionOf(yml) !== version) throw new Error(`latest-mac.yml is for ${versionOf(yml) ?? 'no version'}, not ${version}`)
  return yml.replace(/^(\s*(?:-\s+)?(?:url|path):\s*)(['"]?)([^'"\s]+)\2\s*$/gm, (line, key, _quote, file) => {
    if (file.includes('/')) return line
    return `${key}../releases/${version}/${file}`
  })
}

/** The version a latest-mac.yml announces. */
export function versionOf(yml) {
  return /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(yml)?.[1] ?? null
}

/** Adds release notes (Markdown) to a latest-mac.yml, replacing any it had. */
export function withReleaseNotes(yml, notes) {
  const text = notes.trim()
  // The old block runs from its key over every indented or blank line (notes have blank lines).
  const lines = yml.split('\n')
  const start = lines.findIndex((line) => line.startsWith('releaseNotes:'))
  let end = start + 1
  while (start !== -1 && end < lines.length && (lines[end] === '' || /^[ \t]/.test(lines[end]))) end++
  const without = start === -1 ? yml : [...lines.slice(0, start), ...lines.slice(end)].join('\n').replace(/\n*$/, '\n')
  if (!text) return without
  const block = text.split('\n').map((line) => (line ? `  ${line}` : '')).join('\n')
  return `${without.replace(/\n*$/, '\n')}releaseNotes: |\n${block}\n`
}

/**
 * Sets the checksum and size latest-mac.yml records for one file. Stapling a dmg after
 * electron-builder wrote the yml changes its bytes, so its entry is refreshed from the final file.
 */
export function withFileEntry(yml, file, sha512, size) {
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const entry = new RegExp(`(-\\s+url:\\s*['"]?${escaped}['"]?\\s*\\n\\s+sha512:\\s*)\\S+(\\s*\\n\\s+size:\\s*)\\d+`)
  if (!entry.test(yml)) throw new Error(`latest-mac.yml has no entry for ${file}`)
  return yml.replace(entry, `$1${sha512}$2${size}`)
}

/** The files a finished macOS build must have before any of it is published. */
export function requiredFiles(version) {
  return ['arm64', 'x64'].flatMap((arch) => [
    `Vocalis-${version}-${arch}.zip`,
    `Vocalis-${version}-${arch}.zip.blockmap`,
    `Vocalis-${version}-${arch}.dmg`,
  ])
}
