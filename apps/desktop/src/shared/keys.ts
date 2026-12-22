import type { KeyCode, Platform, Shortcut } from '@undertone/core/types'

const MODIFIER_ORDER: KeyCode[] = [
  'Fn',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'ShiftLeft',
  'ShiftRight',
  'MetaLeft',
  'MetaRight',
]

const MODIFIERS = new Set<KeyCode>(MODIFIER_ORDER)

export function isModifier(code: KeyCode): boolean {
  return MODIFIERS.has(code)
}

/** Modifiers first, in a fixed order, then everything else alphabetically. */
export function sortShortcut(shortcut: Shortcut): Shortcut {
  const rank = (code: KeyCode): number => {
    const index = MODIFIER_ORDER.indexOf(code)
    return index === -1 ? MODIFIER_ORDER.length : index
  }
  return [...new Set(shortcut)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

export function shortcutsEqual(a: Shortcut, b: Shortcut): boolean {
  if (a.length !== b.length) return false
  const other = new Set(b)
  return a.every((code) => other.has(code))
}

/** True when the chord contains a key that types something, which would leak into the focused app. */
export function hasPrintableKey(shortcut: Shortcut): boolean {
  return shortcut.some((code) => !isModifier(code) && !/^(Escape|F\d{1,2}|CapsLock)$/.test(code))
}

const NAMED_KEYS: Record<string, string> = {
  Space: 'Space',
  Escape: 'Esc',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  CapsLock: 'Caps Lock',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Home: 'Home',
  End: 'End',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  Minus: '-',
  Equal: '=',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  Fn: 'Fn',
}

function modifierLabel(code: KeyCode, platform: Platform): string | null {
  const match = /^(Control|Alt|Shift|Meta)(Left|Right)$/.exec(code)
  if (!match) return null
  const [, name, side] = match
  const mac = platform === 'darwin'
  const base =
    name === 'Control'
      ? mac
        ? '⌃'
        : 'Ctrl'
      : name === 'Alt'
        ? mac
          ? '⌥'
          : 'Alt'
        : name === 'Shift'
          ? mac
            ? '⇧'
            : 'Shift'
          : mac
            ? '⌘'
            : platform === 'win32'
              ? 'Win'
              : 'Super'
  return side === 'Right' ? `Right ${base}` : base
}

export function keyLabel(code: KeyCode, platform: Platform): string {
  const modifier = modifierLabel(code, platform)
  if (modifier) return modifier
  const named = NAMED_KEYS[code]
  if (named) return named
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter?.[1]) return letter[1]
  const digit = /^Digit(\d)$/.exec(code)
  if (digit?.[1]) return digit[1]
  const numpad = /^Numpad(.+)$/.exec(code)
  if (numpad?.[1]) return `Num ${numpad[1]}`
  return code
}

export function shortcutLabels(shortcut: Shortcut, platform: Platform): string[] {
  return sortShortcut(shortcut).map((code) => keyLabel(code, platform))
}

const ACCELERATOR_KEYS: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Return',
  Escape: 'Escape',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
}

function acceleratorKey(code: KeyCode): string | null {
  const named = ACCELERATOR_KEYS[code]
  if (named) return named
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter?.[1]) return letter[1]
  const digit = /^Digit(\d)$/.exec(code)
  if (digit?.[1]) return digit[1]
  const numpad = /^Numpad(\d)$/.exec(code)
  if (numpad?.[1]) return `num${numpad[1]}`
  const fn = /^F(\d{1,2})$/.exec(code)
  if (fn?.[1] && Number(fn[1]) >= 1 && Number(fn[1]) <= 24) return `F${fn[1]}`
  return null
}

/**
 * Turns a chord into an Electron accelerator (`Alt+K`, `Command+Shift+L`) for a shortcut that is
 * registered with the system rather than observed through the key hook, so that its key is not
 * also typed into the focused app. Returns null when the chord cannot be one: it needs exactly
 * one non-modifier key and, unless that is a function key, at least one modifier. Fn is not
 * available to system shortcuts. Accelerators cannot tell left from right modifiers, so either
 * side works.
 */
export function chordToAccelerator(shortcut: Shortcut, platform: Platform): string | null {
  const keys = sortShortcut(shortcut)
  const modifiers = new Set<string>()
  const others: KeyCode[] = []
  for (const code of keys) {
    if (code === 'Fn') return null
    const match = /^(Control|Alt|Shift|Meta)(Left|Right)$/.exec(code)
    if (match?.[1]) {
      const name = match[1]
      modifiers.add(name === 'Meta' ? (platform === 'darwin' ? 'Command' : 'Super') : name)
    } else {
      others.push(code)
    }
  }
  if (others.length !== 1) return null
  const key = acceleratorKey(others[0] as KeyCode)
  if (!key) return null
  if (modifiers.size === 0 && !/^F\d+$/.test(key)) return null
  const order = ['Command', 'Control', 'Alt', 'Shift', 'Super']
  return [...order.filter((name) => modifiers.has(name)), key].join('+')
}
