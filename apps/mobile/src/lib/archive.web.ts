import type { AudioArchive } from './dictation'

const memory = new Map<string, Int16Array>()

export const fileArchive: AudioArchive = {
  save: async (id, pcm) => void memory.set(id, pcm),
  load: async (id) => memory.get(id) ?? null,
  remove: async (id) => void memory.delete(id),
}

export function pruneArchive(keep: Set<string>): void {
  for (const id of memory.keys()) if (!keep.has(id)) memory.delete(id)
}
