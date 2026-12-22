import { toInt16 } from '@undertone/core/audio'
import { Directory, File, Paths } from 'expo-file-system'
import type { AudioArchive } from './dictation'

/** Failed dictations' audio, as raw PCM in the app's own documents (never in the shared container). */
function folder(): Directory {
  const directory = new Directory(Paths.document, 'failed-dictations')
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true })
  return directory
}

const fileFor = (id: string): File => new File(folder(), `${id.replace(/[^\w-]/g, '')}.pcm`)

export const fileArchive: AudioArchive = {
  async save(id, pcm) {
    const file = fileFor(id)
    if (!file.exists) file.create()
    file.write(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength))
  },
  async load(id) {
    const file = fileFor(id)
    return file.exists ? toInt16(await file.bytes()) : null
  },
  async remove(id) {
    const file = fileFor(id)
    if (file.exists) file.delete()
  },
}

/** Deletes saved audio whose History entry is gone (deleted, pruned or cleared). */
export function pruneArchive(keep: Set<string>): void {
  for (const item of folder().list()) {
    if (item instanceof File && !keep.has(item.name.replace(/\.pcm$/, ''))) item.delete()
  }
}
