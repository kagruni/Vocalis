import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * The app used to be called "Undertone". Electron derives the data folder from the app name, so
 * after the rename the data lives in a new sibling folder (e.g. `~/Library/Application Support/
 * Vocalis` instead of `.../Undertone`). This is the only place the old name is meant to remain:
 * it is how existing settings, history and meetings are found and carried over.
 */
const LEGACY_FOLDER = 'Undertone'
const LEGACY_DATABASE = 'undertone.sqlite'
const DATABASE = 'vocalis.sqlite'

/** Everything the app itself keeps in its data folder. Chromium's own folders are left behind. */
const APP_FILES = ['settings.json', 'secrets.json', 'speaker-watch.json', 'meetings', 'voices']
const DATABASE_SUFFIXES = ['', '-wal', '-shm']

export interface LegacyCopyResult {
  from: string
  copied: string[]
}

/**
 * Copies the app's files from the old data folder into `userData`, once: only while `userData`
 * holds neither settings nor a database yet. Copies rather than moves, so the old folder (and an
 * old build still installed) stays intact. Saved API keys may not decrypt under the new name,
 * since the keychain entry is per app name; `SecretStore` then treats them as not set.
 */
export function copyLegacyData(userData: string): LegacyCopyResult | null {
  const legacy = join(dirname(userData), LEGACY_FOLDER)
  if (legacy === userData || !existsSync(legacy)) return null
  if (existsSync(join(userData, 'settings.json')) || existsSync(join(userData, DATABASE))) return null
  if (!existsSync(join(legacy, 'settings.json')) && !existsSync(join(legacy, LEGACY_DATABASE))) return null

  mkdirSync(userData, { recursive: true, mode: 0o700 })
  const copied: string[] = []
  const copy = (from: string, to: string): void => {
    const source = join(legacy, from)
    if (!existsSync(source)) return
    try {
      cpSync(source, join(userData, to), { recursive: true, force: false, errorOnExist: false, preserveTimestamps: true })
      copied.push(from)
    } catch (error) {
      console.error(`Could not copy ${source} from the old data folder:`, error)
    }
  }
  for (const name of APP_FILES) copy(name, name)
  // The database and its write-ahead log travel together, under the new file name.
  if (existsSync(join(legacy, LEGACY_DATABASE))) {
    for (const suffix of DATABASE_SUFFIXES) copy(LEGACY_DATABASE + suffix, DATABASE + suffix)
  }
  return { from: legacy, copied }
}
