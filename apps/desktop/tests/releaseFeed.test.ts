import { describe, expect, it } from 'vitest'
import { channelFeed, requiredFiles, versionOf, withFileEntry, withReleaseNotes } from '../scripts/release/feed.mjs'

/** What electron-builder writes next to a two-architecture macOS build. */
const YML = `version: 0.2.0
files:
  - url: Vocalis-0.2.0-arm64.zip
    sha512: armzip==
    size: 101
  - url: Vocalis-0.2.0-arm64.dmg
    sha512: armdmg==
    size: 102
  - url: Vocalis-0.2.0-x64.zip
    sha512: x64zip==
    size: 103
  - url: Vocalis-0.2.0-x64.dmg
    sha512: x64dmg==
    size: 104
path: Vocalis-0.2.0-arm64.zip
sha512: armzip==
releaseDate: '2026-12-05T10:00:00.000Z'
`

describe('release feed', () => {
  it('points a channel at the release folder, leaving everything else as it was', () => {
    const feed = channelFeed(YML, '0.2.0')
    expect(feed).toBe(
      YML.replace(/(url|path): Vocalis/g, '$1: ../releases/0.2.0/Vocalis'),
    )
    // Resolved the way the updater does, against the channel folder.
    const base = new URL('https://eu2.contabostorage.com/abc:vocalis/mac-updates/stable/')
    expect(new URL('../releases/0.2.0/Vocalis-0.2.0-arm64.zip', base).pathname).toBe(
      '/abc:vocalis/mac-updates/releases/0.2.0/Vocalis-0.2.0-arm64.zip',
    )
  })

  it('refuses a feed for another version, and leaves paths that are not bare names alone', () => {
    expect(() => channelFeed(YML, '0.3.0')).toThrow()
    const odd = YML.replace('path: Vocalis-0.2.0-arm64.zip', 'path: https://elsewhere.example/x.zip')
    expect(channelFeed(odd, '0.2.0')).toContain('path: https://elsewhere.example/x.zip')
  })

  it('reads the version', () => {
    expect(versionOf(YML)).toBe('0.2.0')
    expect(versionOf("version: '1.0.0-beta.1'\n")).toBe('1.0.0-beta.1')
    expect(versionOf('files: []\n')).toBe(null)
  })

  it('refreshes one file entry after the dmg was stapled', () => {
    const updated = withFileEntry(YML, 'Vocalis-0.2.0-arm64.dmg', 'stapled==', 999)
    expect(updated).toContain('  - url: Vocalis-0.2.0-arm64.dmg\n    sha512: stapled==\n    size: 999\n')
    expect(updated).toContain('  - url: Vocalis-0.2.0-arm64.zip\n    sha512: armzip==\n    size: 101\n')
    expect(() => withFileEntry(YML, 'Vocalis-9.9.9-arm64.dmg', 'x', 1)).toThrow()
  })

  it('adds release notes as a block, replacing earlier ones', () => {
    const once = withReleaseNotes(YML, '- Faster dictation\n\n- Fixed: meetings')
    expect(once.endsWith('releaseNotes: |\n  - Faster dictation\n\n  - Fixed: meetings\n')).toBe(true)
    const twice = withReleaseNotes(once, 'Only this')
    expect(twice.match(/releaseNotes/g)?.length).toBe(1)
    expect(twice.endsWith('releaseNotes: |\n  Only this\n')).toBe(true)
    expect(versionOf(twice)).toBe('0.2.0')
    expect(withReleaseNotes(once, '  ')).toBe(YML)
  })

  it('lists the files a complete build has', () => {
    expect(requiredFiles('0.2.0')).toEqual([
      'Vocalis-0.2.0-arm64.zip',
      'Vocalis-0.2.0-arm64.zip.blockmap',
      'Vocalis-0.2.0-arm64.dmg',
      'Vocalis-0.2.0-x64.zip',
      'Vocalis-0.2.0-x64.zip.blockmap',
      'Vocalis-0.2.0-x64.dmg',
    ])
  })
})
