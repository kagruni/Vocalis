// What a phone keyboard can learn about the field it is typing into, and how that picks a style.
// The iOS keyboard cannot see which app it is in, only hints the field
// gives about itself: its content type, keyboard type and return key. Those hints rarely say more
// than "this is an address or a search box", so the style the user picks on the keyboard's style
// chip is remembered per kind of field, and as the last choice overall.

import type { AppCategory, StyleId } from '../types'

/**
 * What a text field says about itself. The names follow UIKit (`UITextContentType`,
 * `UIKeyboardType`, `UIReturnKeyType`) without the prefixes, e.g. `emailAddress`, `URL`,
 * `webSearch`, `search`; Android hosts map their input types onto the same names.
 */
export interface FieldHints {
  /** `UITextContentType` raw value, e.g. `emailAddress`, `url`, `username`, `oneTimeCode`. */
  textContentType?: string | null
  /** `UIKeyboardType`, e.g. `default`, `emailAddress`, `URL`, `numberPad`, `webSearch`, `twitter`. */
  keyboardType?: string | null
  /** `UIReturnKeyType`, e.g. `default`, `send`, `search`, `go`. */
  returnKeyType?: string | null
}

/** The kinds of field the keyboard tells apart. Each remembers its own style choice. */
export type FieldKind = 'text' | 'message' | 'search' | 'url' | 'emailAddress' | 'username' | 'number' | 'code'

/** Fields where dictation makes no sense; the keyboard hands them to the next system keyboard. */
const NUMERIC_KEYBOARDS = new Set(['numberPad', 'phonePad', 'decimalPad', 'asciiCapableNumberPad', 'numbersAndPunctuation'])

const CONTENT_KINDS: Record<string, FieldKind> = {
  emailAddress: 'emailAddress',
  url: 'url',
  URL: 'url',
  username: 'username',
  password: 'code',
  newPassword: 'code',
  oneTimeCode: 'code',
  telephoneNumber: 'number',
  creditCardNumber: 'number',
  postalCode: 'number',
  flightNumber: 'number',
  shipmentTrackingNumber: 'number',
}

export function fieldKindFromHints(hints: FieldHints): FieldKind {
  const content = hints.textContentType ?? ''
  const fromContent = CONTENT_KINDS[content]
  if (fromContent) return fromContent
  const keyboard = hints.keyboardType ?? ''
  if (NUMERIC_KEYBOARDS.has(keyboard)) return 'number'
  if (keyboard === 'emailAddress') return 'emailAddress'
  if (keyboard === 'URL') return 'url'
  if (keyboard === 'webSearch' || hints.returnKeyType === 'search' || hints.returnKeyType === 'google' || hints.returnKeyType === 'yahoo') {
    return 'search'
  }
  if (hints.returnKeyType === 'send' || keyboard === 'twitter') return 'message'
  return 'text'
}

/**
 * Fields the keyboard should not dictate into at all and hands to the next keyboard: numbers,
 * phone numbers, codes and email addresses (an address is faster to type).
 */
export function shouldHandOffField(kind: FieldKind): boolean {
  return kind === 'number' || kind === 'code' || kind === 'emailAddress'
}

/**
 * The kind of app a field belongs to, as far as the field can tell. Addresses, URLs, user names
 * and search boxes are `other`. Nothing in a field reliably says "work" or "personal", so a plain
 * text or message field gets the category the user chose for the keyboard in Settings.
 */
export function categoryForField(kind: FieldKind, keyboardDefault: AppCategory): AppCategory {
  switch (kind) {
    case 'text':
    case 'message':
      return keyboardDefault
    default:
      return 'other'
  }
}

/** Style choices the keyboard has remembered from its style chip. */
export interface RememberedStyles {
  byKind: Partial<Record<FieldKind, StyleId>>
  /** The most recent choice in any field. */
  last: StyleId | null
}

/**
 * The style a dictation in this field uses: the chip choice remembered for this kind of field,
 * else the last chip choice anywhere, else the style set for the category in Settings.
 */
export function resolveFieldStyle(input: {
  kind: FieldKind
  category: AppCategory
  styles: Record<AppCategory, StyleId>
  remembered: RememberedStyles
}): StyleId {
  return input.remembered.byKind[input.kind] ?? input.remembered.last ?? input.styles[input.category]
}

/** Records a style picked on the chip, for this kind of field and as the last choice. */
export function rememberFieldStyle(remembered: RememberedStyles, kind: FieldKind, style: StyleId): RememberedStyles {
  return { byKind: { ...remembered.byKind, [kind]: style }, last: style }
}
