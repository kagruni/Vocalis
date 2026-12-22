import * as DocumentPicker from 'expo-document-picker'
import type { ImportKind, PickedFile } from './imports'

/** The web preview: the browser's file chooser. */
export async function pickImportFiles(kind: ImportKind): Promise<PickedFile[] | null> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: kind !== 'granola', base64: false })
  if (result.canceled) return null
  return Promise.all(
    result.assets.map(async (asset) => ({
      name: asset.name,
      bytes: asset.file ? new Uint8Array(await asset.file.arrayBuffer()) : new Uint8Array(await (await fetch(asset.uri)).arrayBuffer()),
      modifiedAt: asset.lastModified ?? null,
    })),
  )
}
