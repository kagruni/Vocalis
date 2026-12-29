import type { KeyCode } from '@undertone/core/types'
import { fromHookCode, toHookCode } from './keymap'

export type KeyListener = (code: KeyCode, down: boolean) => void

/** The slice of `uiohook-napi` this app uses. */
interface KeyboardHook {
  on(event: 'keydown' | 'keyup', listener: (event: { keycode: number }) => void): unknown
  start(): void
  stop(): void
  keyTap(key: number, modifiers?: number[]): void
}

/**
 * Watches every keystroke system-wide and can synthesise key presses. Observation is passive:
 * keys still reach the focused app. Additional sources (the native macOS helper, for Fn) feed
 * in through `inject` so chord detection sees one merged stream.
 */
export class InputService {
  private hook: KeyboardHook | null = null
  private readonly held = new Set<KeyCode>()
  private started = false

  constructor(
    private readonly onKey: KeyListener,
    /** A key without a known code went down. */
    private readonly onUnknownKey: () => void = () => {},
  ) {}

  /** Whether keystrokes are currently being observed. */
  get running(): boolean {
    return this.started
  }

  /**
   * Begins observing. Returns false when the native hook cannot load or start, e.g. on a
   * machine without a display server; the app then works from its own buttons only.
   */
  async start(): Promise<boolean> {
    if (this.started) return true
    try {
      if (!this.hook) {
        const { uIOhook } = await import('uiohook-napi')
        const hook = uIOhook as unknown as KeyboardHook
        hook.on('keydown', (event) => this.dispatch(fromHookCode(event.keycode), true))
        hook.on('keyup', (event) => this.dispatch(fromHookCode(event.keycode), false))
        this.hook = hook
      }
      this.hook.start()
      this.started = true
    } catch (error) {
      console.warn('[input] global key hook unavailable:', error instanceof Error ? error.message : error)
      this.started = false
    }
    return this.started
  }

  stop(): void {
    if (!this.started) return
    try {
      this.hook?.stop()
    } catch {
      // Already torn down.
    }
    this.started = false
    this.held.clear()
  }

  /** Feeds in a key event observed elsewhere. */
  inject(code: KeyCode, down: boolean): void {
    this.dispatch(code, down)
  }

  /** Presses and releases `code` while `modifiers` are held. Returns false if it could not be sent. */
  tap(code: KeyCode, modifiers: KeyCode[] = []): boolean {
    const key = toHookCode(code)
    const mods = modifiers.map(toHookCode)
    if (!this.hook || !this.started || key === null || mods.some((mod) => mod === null)) return false
    try {
      this.hook.keyTap(key, mods as number[])
      return true
    } catch {
      return false
    }
  }

  /**
   * Resolves once no key is physically held, or after `timeoutMs`. Synthesised shortcuts are
   * combined with whatever the user is still holding, so wait before sending one.
   */
  async waitForRelease(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (this.held.size > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    // Anything still "held" past the deadline is a key-up we never saw.
    this.held.clear()
  }

  private dispatch(code: KeyCode | null, down: boolean): void {
    if (!code) {
      if (down) this.onUnknownKey()
      return
    }
    if (down) this.held.add(code)
    else this.held.delete(code)
    this.onKey(code, down)
  }
}
