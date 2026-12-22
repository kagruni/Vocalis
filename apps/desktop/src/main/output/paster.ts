import type { KeyCode } from '@undertone/core/types'
import type { ClipboardMarks } from './clipboardMarks'

/** The system clipboard, reduced to what pasting needs. */
export interface ClipboardLike {
  readText(): Promise<string>
  writeText(text: string): Promise<void>
  /**
   * Writes text that is only passing through for a paste, marked so clipboard history apps leave
   * it out where the platform has such a convention. Falls back to `writeText` when absent.
   */
  writeTransient?(text: string): Promise<void>
  clear(): Promise<void>
  /** Captures the current contents in whatever formats can be put back. */
  snapshot(): Promise<unknown>
  restore(snapshot: unknown): Promise<void>
}

export interface PasterDeps {
  clipboard: ClipboardLike
  platform: NodeJS.Platform
  /** Whether synthetic keystrokes will actually reach other apps right now. */
  canSendKeys(): boolean
  tap(code: KeyCode, modifiers: KeyCode[]): boolean
  waitForRelease(timeoutMs: number): Promise<void>
  sleep?(ms: number): Promise<void>
  /** Told about every clipboard write, so the copied-link history can ignore the app's own. */
  marks?: Pick<ClipboardMarks, 'mark' | 'hold'>
}

const RELEASE_TIMEOUT_MS = 600
/** Gives the pasteboard a moment to publish before the paste shortcut reads it. */
const SETTLE_MS = 40
/** How long the target app gets to read the clipboard before the old contents come back. */
const RESTORE_DELAY_MS = 700
const COPY_WAIT_MS = 500

/**
 * Gets text into (and out of) whatever app has focus by driving its own copy and paste
 * shortcuts, which works everywhere a person could paste by hand.
 */
export class Paster {
  private readonly sleep: (ms: number) => Promise<void>

  constructor(private readonly deps: PasterDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  private get modifier(): KeyCode {
    return this.deps.platform === 'darwin' ? 'MetaLeft' : 'ControlLeft'
  }

  /**
   * Pastes text into the focused app. The text only passes through the clipboard: it is written
   * marked as transient (see `ClipboardLike.writeTransient`) and the previous contents always come
   * back afterwards, so a dictation never stays on the clipboard. Returns `failed`, leaving the
   * clipboard untouched, when the paste keystroke cannot be sent.
   */
  async paste(text: string): Promise<'pasted' | 'failed'> {
    const { clipboard } = this.deps
    if (!this.deps.canSendKeys()) return 'failed'

    await this.deps.waitForRelease(RELEASE_TIMEOUT_MS)
    const previous = await clipboard.snapshot()
    this.deps.marks?.mark(text)
    if (clipboard.writeTransient) await clipboard.writeTransient(text)
    else await clipboard.writeText(text)
    await this.sleep(SETTLE_MS)
    const sent = this.deps.tap('KeyV', [this.modifier])

    // Without a paste nothing needs to read the text, so it goes straight away.
    const restoring = (sent ? this.sleep(RESTORE_DELAY_MS) : Promise.resolve()).then(async () => {
      // Leave it alone if something else has been copied in the meantime.
      if ((await clipboard.readText()) === text) await this.restore(previous)
    })
    if (!sent) {
      await restoring.catch(() => {})
      return 'failed'
    }
    void restoring.catch(() => {})
    return 'pasted'
  }

  /** Selects everything in the focused text field. Returns false if the keystroke could not be sent. */
  async selectAll(): Promise<boolean> {
    if (!this.deps.canSendKeys()) return false
    await this.deps.waitForRelease(RELEASE_TIMEOUT_MS)
    const sent = this.deps.tap('KeyA', [this.modifier])
    await this.sleep(SETTLE_MS)
    return sent
  }

  /** Reads the focused app's selection by copying it, then puts the clipboard back. */
  async copySelection(): Promise<string> {
    const { clipboard } = this.deps
    if (!this.deps.canSendKeys()) return ''
    // What the other app copies here is the selection being read, not something the user copied.
    const release = this.deps.marks?.hold()
    try {
      const previous = await clipboard.snapshot()
      await clipboard.clear()

      await this.deps.waitForRelease(RELEASE_TIMEOUT_MS)
      await this.sleep(SETTLE_MS)
      let selection = ''
      if (this.deps.tap('KeyC', [this.modifier])) {
        for (let waited = 0; waited < COPY_WAIT_MS && !selection; waited += 25) {
          await this.sleep(25)
          selection = await clipboard.readText()
        }
      }
      await this.restore(previous)
      return selection
    } finally {
      release?.()
    }
  }

  /** Puts earlier clipboard contents back, marked as the app's own write. */
  private async restore(snapshot: unknown): Promise<void> {
    const { clipboard, marks } = this.deps
    const release = marks?.hold()
    try {
      await clipboard.restore(snapshot)
      marks?.mark(await clipboard.readText())
    } finally {
      release?.()
    }
  }
}

/**
 * What the pill says when a paste could not be sent. The text is kept for Paste last transcript
 * rather than left on the clipboard, so the way to get it is that shortcut (or the tray menu).
 */
export function notPastedMessage(pasteLastLabel: string, platform: NodeJS.Platform = process.platform): string {
  const mac = platform === 'darwin'
  const retry = pasteLastLabel
    ? `press ${pasteLastLabel}`
    : `choose Paste last transcript from the ${mac ? 'menu bar' : 'tray'} icon`
  return mac ? `Couldn't type here. Allow Accessibility for Vocalis, then ${retry}` : `Couldn't type here. To try again, ${retry}`
}
