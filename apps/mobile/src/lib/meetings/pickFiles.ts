import * as DocumentPicker from 'expo-document-picker'
import { File } from 'expo-file-system'
import { checkPickedSizes, type ImportKind, type PickedFile } from './imports'

/** What the picker offers for each kind of import. Text types are broad: exports are often labelled oddly. */
const TYPES: Record<ImportKind, string[]> = {
  file: ['text/*', 'application/x-subrip', 'application/octet-stream', 'text/markdown', 'text/vtt'],
  granola: ['text/csv', 'text/comma-separated-values', 'application/csv', 'text/*', 'application/vnd.ms-excel'],
  otter: ['application/zip', 'application/x-zip-compressed', 'text/plain', 'application/octet-stream'],
}

/**
 * Lets the user pick files for an import and reads them. `null` when they cancelled. Sizes are
 * checked against the import's limits before anything is read into memory (`checkPickedSizes`).
 */
export async function pickImportFiles(kind: ImportKind): Promise<PickedFile[] | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: TYPES[kind], multiple: kind !== 'granola', copyToCacheDirectory: true })
  if (result.canceled) return null
  const picked = result.assets.map((asset) => {
    const file = new File(asset.uri)
    return { asset, file, name: asset.name, size: asset.size ?? file.size ?? null }
  })
  const files: PickedFile[] = []
  try {
    const plan = checkPickedSizes(kind, picked)
    for (const [index, { asset, file, name }] of picked.entries()) {
      // The picker reads the original's modification time on both platforms; the copy's is a fallback.
      const modifiedAt = validTime(asset.lastModified) ?? validTime(file.lastModified)
      if (plan[index] === 'too-large') {
        files.push({ name, bytes: new Uint8Array(0), modifiedAt, tooLarge: true })
        continue
      }
      files.push({ name, bytes: new Uint8Array(await file.arrayBuffer()), modifiedAt })
    }
  } finally {
    // The picker's copies have done their job.
    for (const { file } of picked) {
      try {
        if (file.exists) file.delete()
      } catch {
        // Left for the system to clear with the cache.
      }
    }
  }
  return files
}

function validTime(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}
