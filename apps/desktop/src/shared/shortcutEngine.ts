import type { KeyCode, Shortcut } from '@undertone/core/types'

/** Action name → chord. Names are opaque here; the caller decides what each one means. */
export type ShortcutBindings = Record<string, Shortcut>

export interface ShortcutEngineHandlers {
  /** The held keys now match this action's chord exactly. */
  onActivate(action: string): void
  /** A key belonging to an active action's chord was released. */
  onRelease(action: string): void
  /** A tap-only chord is held. It activates once released, unless another key goes down first. */
  onArm(action: string): void
  /** A key went down that neither completes nor leads toward any chord. */
  onForeignKey(code: KeyCode): void
}

/** A key reported down for this long without a matching key-up is assumed to have been missed. */
const STALE_KEY_MS = 120_000

/**
 * Turns a stream of raw key-down / key-up events into chord activations.
 *
 * A chord activates only when the set of held keys equals it exactly, so holding an extra
 * modifier makes it a different chord. Activation is sticky until one of the chord's own keys
 * is released, which lets a longer chord (push-to-talk + another key) activate on top of a
 * shorter one without the shorter one being reported as released.
 *
 * A tap-only chord activates when its keys are let go again with nothing else pressed in between,
 * so typing a character that needs the same modifiers (⌥⇧7) does not trigger it.
 */
export class ShortcutEngine {
  private bindings: [string, Set<KeyCode>][] = []
  private readonly pressed = new Map<KeyCode, number>()
  private readonly active = new Set<string>()
  private armed: [string, Set<KeyCode>] | null = null
  /** Another key was pressed since the keyboard was last untouched, so no tap-only chord counts. */
  private interrupted = false

  constructor(
    bindings: ShortcutBindings,
    private readonly handlers: ShortcutEngineHandlers,
    private readonly tapOnly: ReadonlySet<string> = new Set(),
    private readonly now: () => number = Date.now,
  ) {
    this.setBindings(bindings)
  }

  setBindings(bindings: ShortcutBindings): void {
    this.bindings = Object.entries(bindings)
      .filter(([, chord]) => chord.length > 0)
      .map(([action, chord]): [string, Set<KeyCode>] => [action, new Set(chord)])
    this.active.clear()
    this.armed = null
  }

  /** Forget every held key, e.g. after the machine wakes or input monitoring restarts. */
  reset(): void {
    this.pressed.clear()
    this.active.clear()
    this.armed = null
  }

  /** A key that is not tracked here went down, so a held tap-only chord was part of something else. */
  disarm(): void {
    this.interrupted = true
    this.armed = null
  }

  get heldKeyCount(): number {
    return this.pressed.size
  }

  keyDown(code: KeyCode): void {
    const time = this.now()
    for (const [key, since] of this.pressed) {
      if (time - since > STALE_KEY_MS) this.pressed.delete(key)
    }
    if (this.pressed.has(code)) return // auto-repeat
    if (this.pressed.size === 0) this.interrupted = false
    if (!this.bindings.some(([action, chord]) => this.tapOnly.has(action) && chord.has(code))) this.disarm()
    this.pressed.set(code, time)

    const held = new Set(this.pressed.keys())
    // Keys beyond those already accounted for by an active chord, so that e.g. Escape
    // still reads as "cancel" while the push-to-talk key is being held.
    const extra = new Set(held)
    for (const [action, chord] of this.bindings) {
      if (this.active.has(action)) for (const key of chord) extra.delete(key)
    }

    const match =
      this.bindings.find(([, chord]) => sameKeys(chord, held)) ??
      (extra.size > 0 ? this.bindings.find(([, chord]) => sameKeys(chord, extra)) : undefined)
    if (match) {
      const [action] = match
      if (this.tapOnly.has(action)) {
        if (this.interrupted) return
        this.armed = match
        this.handlers.onArm(action)
        return
      }
      if (!this.active.has(action)) {
        this.active.add(action)
        this.handlers.onActivate(action)
      }
      return
    }
    const leadsSomewhere = this.bindings.some(
      ([, chord]) => isSubset(held, chord) || (extra.size > 0 && isSubset(extra, chord)),
    )
    if (!leadsSomewhere) this.handlers.onForeignKey(code)
  }

  keyUp(code: KeyCode): void {
    if (!this.pressed.delete(code)) return
    for (const [action, chord] of this.bindings) {
      if (this.active.has(action) && chord.has(code)) {
        this.active.delete(action)
        this.handlers.onRelease(action)
      }
    }
    if (!this.armed) return
    const [action, chord] = this.armed
    for (const key of chord) if (this.pressed.has(key)) return
    this.armed = null
    this.handlers.onActivate(action)
  }
}

function isSubset(keys: Set<KeyCode>, chord: Set<KeyCode>): boolean {
  for (const key of keys) {
    if (!chord.has(key)) return false
  }
  return true
}

function sameKeys(chord: Set<KeyCode>, keys: Set<KeyCode>): boolean {
  return chord.size === keys.size && isSubset(keys, chord)
}
