/** How long a write of our own is remembered; the clipboard watcher checks twice a second. */
const MARK_TTL_MS = 15_000

/**
 * Remembers what the app itself put on the clipboard, so the copied-link history can tell the
 * app's own writes (pasting a dictation, putting the clipboard back, the picker's copy) from
 * copies the user made.
 */
export class ClipboardMarks {
  private readonly marks = new Map<string, number>()
  private holds = 0

  constructor(private readonly now: () => number = Date.now) {}

  /** Records text the app is about to write. */
  mark(text: string): void {
    const now = this.now()
    for (const [marked, at] of this.marks) if (now - at > MARK_TTL_MS) this.marks.delete(marked)
    this.marks.set(text, now)
  }

  /** Whether this text was written by the app recently. */
  isOwn(text: string): boolean {
    const at = this.marks.get(text)
    return at !== undefined && this.now() - at <= MARK_TTL_MS
  }

  /**
   * Declares that the app is working the clipboard (copying a selection out of another app,
   * putting the old contents back). Nothing seen meanwhile is the user's. Call the returned
   * function when done.
   */
  hold(): () => void {
    this.holds += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.holds -= 1
    }
  }

  get holding(): boolean {
    return this.holds > 0
  }
}
