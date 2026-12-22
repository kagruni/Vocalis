import { File } from 'expo-file-system'
import { sharedDirectory } from './paths'
import { parseSettings, serializeSettings, type MobileSettings } from './settings'

function settingsFile(): File {
  const directory = sharedDirectory()
  if (!directory) throw new Error('No storage directory is available')
  return new File(directory, 'settings.json')
}

export function loadSettings(): MobileSettings {
  const file = settingsFile()
  // A crash between removing the old file and moving the new one into place leaves only the
  // finished temporary file.
  const temp = tempFile(file)
  const source = file.exists ? file : temp.exists ? temp : null
  const text = source ? source.textSync() : null
  const settings = parseSettings(text)
  // Keep what parsing changed (the once-per-install model check), so it is not redone.
  if (text !== null && serializeSettings(settings) !== text) saveSettings(settings)
  return settings
}

/**
 * Writes the whole file next to the old one and then moves it over, so the keyboard never reads
 * a half-written file and a crash mid-write keeps the previous settings.
 */
export function saveSettings(settings: MobileSettings): void {
  const file = settingsFile()
  const temp = tempFile(file)
  temp.create({ intermediates: true, overwrite: true })
  temp.writeSync(serializeSettings(settings))
  temp.moveSync(file, { overwrite: true })
}

function tempFile(file: File): File {
  return new File(file.parentDirectory, `${file.name}.tmp`)
}
