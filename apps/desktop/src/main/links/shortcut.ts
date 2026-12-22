import { chordToAccelerator, isModifier } from '@shared/keys'
import type { LinkShortcutStatus } from '@shared/types'
import type { Platform, Shortcut } from '@undertone/core/types'

/** Electron's `globalShortcut`, reduced to what is used. */
export interface ShortcutRegistry {
  register(accelerator: string, callback: () => void): boolean
  unregister(accelerator: string): void
}

/**
 * One shortcut registered with the operating system, which swallows its key so nothing is typed
 * into the focused app. Unlike the hold shortcuts, which are watched through the key hook, this
 * only fires on press. Paused while Settings records a new shortcut.
 */
export class GlobalShortcutBinding {
  private shortcut: Shortcut = []
  private registered: string | null = null
  private paused = false
  private current: LinkShortcutStatus = { state: 'off', accelerator: null }

  constructor(
    private readonly registry: ShortcutRegistry,
    private readonly platform: Platform,
    private readonly onPress: () => void,
  ) {}

  get status(): LinkShortcutStatus {
    return this.current
  }

  /** The non-modifier key is swallowed by the system registration, so it must not reach the hook. */
  swallows(code: Shortcut[number]): boolean {
    return this.registered !== null && !isModifier(code) && this.shortcut.includes(code)
  }

  /** Binds a new chord (an empty one unbinds). Returns how that went. */
  set(shortcut: Shortcut, enabled = true): LinkShortcutStatus {
    this.shortcut = enabled ? shortcut : []
    return this.apply()
  }

  pause(): void {
    this.paused = true
    this.apply()
  }

  resume(): void {
    this.paused = false
    this.apply()
  }

  dispose(): void {
    this.release()
  }

  private release(): void {
    if (this.registered) this.registry.unregister(this.registered)
    this.registered = null
  }

  private apply(): LinkShortcutStatus {
    const accelerator = this.shortcut.length > 0 ? chordToAccelerator(this.shortcut, this.platform) : null
    if (this.shortcut.length === 0) {
      this.release()
      this.current = { state: 'off', accelerator: null }
    } else if (!accelerator) {
      this.release()
      this.current = { state: 'invalid', accelerator: null }
    } else if (this.paused) {
      this.release()
      this.current = { state: 'paused', accelerator }
    } else if (this.registered === accelerator) {
      this.current = { state: 'active', accelerator }
    } else {
      this.release()
      let ok = false
      try {
        ok = this.registry.register(accelerator, this.onPress)
      } catch {
        ok = false
      }
      if (ok) this.registered = accelerator
      // Another app holds it, or the system does not allow it (some Wayland desktops).
      this.current = { state: ok ? 'active' : 'unavailable', accelerator }
    }
    return this.current
  }
}
