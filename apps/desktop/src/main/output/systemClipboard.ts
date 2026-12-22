import { clipboard, ClipboardItem } from 'electron'
import type { ClipboardLike } from './paster'

/** One clipboard entry, read out in full so it survives the clipboard being overwritten. */
type SavedClipboardItem = Record<string, Blob | Electron.ClipboardBookmark>

/**
 * The real clipboard. `writeTransient` asks the platform to keep the text out of clipboard
 * history when it can (on macOS through the native helper; see `pasteboard.writeTransient`) and
 * returns whether that worked. When it cannot, the text is written plainly.
 *
 * Windows and Linux have no marker that clipboard managers agree on, so there the text is written
 * plainly and only putting the previous contents back afterwards keeps it from staying around.
 */
export function createSystemClipboard(writeTransient?: (text: string) => Promise<boolean>): ClipboardLike {
  return {
    readText: async () => clipboard.readText(),
    writeText: async (text) => clipboard.writeText(text),
    writeTransient: async (text) => {
      if (writeTransient && (await writeTransient(text).catch(() => false))) return
      await clipboard.writeText(text)
    },
    clear: async () => clipboard.clear(),
    snapshot: async (): Promise<SavedClipboardItem[]> => {
      const saved: SavedClipboardItem[] = []
      for (const item of await clipboard.read()) {
        const entry: SavedClipboardItem = {}
        for (const type of item.types) {
          try {
            entry[type] = await item.getType(type)
          } catch {
            // A format the OS advertised but would not hand over; restore the rest.
          }
        }
        if (Object.keys(entry).length > 0) saved.push(entry)
      }
      return saved
    },
    restore: async (snapshot) => {
      const saved = snapshot as SavedClipboardItem[]
      if (saved.length === 0) {
        clipboard.clear()
        return
      }
      try {
        await clipboard.write(saved.map((entry) => new ClipboardItem(entry)))
      } catch {
        // Some format could not be written back; plain text is better than nothing.
        const text = saved.map((entry) => entry['text/plain']).find((value) => value instanceof Blob)
        if (text) await clipboard.writeText(await text.text())
        else clipboard.clear()
      }
    },
  }
}
