import type { CallService } from '../calls/callLinks'

// Where to look in each meeting app for who is talking. Kept as data, sent to the macOS helper
// with each watch request, so a rule can be corrected (or overridden from a file in the app's
// data folder) without changing code. Meeting apps change their layout without notice.
//
// The helper walks the app's accessibility tree. In a Chromium browser the page's elements show
// up there with their CSS class names (`AXDOMClassList`), so a rule names the classes that mark
// a talking participant's tile, and where the name sits inside it.

export interface SpeakerWatchRule {
  id: string
  /** Call app ids (see `CALL_APPS`) this rule applies to. */
  appIds: string[]
  /** For a call in a browser: the service whose page is shown. */
  service?: CallService
  /**
   * Only windows whose address contains this are read (browsers). Weak: Chromium windows often
   * report no address to Accessibility, and those are read anyway, so the talking classes must
   * be specific enough on their own.
   */
  host?: string
  /** An element with any of these classes marks a participant who is talking. */
  speakingClasses: string[]
  /**
   * How to get from the talking marker to the participant's tile: the nearest ancestor (or the
   * marker itself) with any of these classes. Empty: the marker is the tile.
   */
  tileClasses: string[]
  /** Inside the tile, the element holding the name has one of these classes. Empty: any text. */
  nameClasses: string[]
  /** Accessibility attributes read for the name, in order. */
  nameAttributes: ('AXDescription' | 'AXTitle' | 'AXValue')[]
  /**
   * Text the app adds to the end of the user's own tile name, which marks it as theirs: "(You)".
   * Only bracketed markers are kept, and they only count as the whole end of the name, so
   * "Youssef" is never taken for the user.
   */
  selfMarkers: string[]
  /**
   * Whether the rule has been checked against the real app. Unchecked rules with no classes are
   * skipped; this whole step can only be tested on a Mac with each app.
   */
  verified: boolean
}

/**
 * The rules shipped with the app. Google Meet in Chromium browsers is the first target; the
 * native apps have placeholders to be filled in during a session on a Mac (see
 * `docs/speaker-rules.md`). A rule with no `speakingClasses` is never run.
 */
export const SPEAKER_WATCH_RULES: readonly SpeakerWatchRule[] = [
  {
    id: 'meet-chromium',
    appIds: ['chrome', 'arc', 'edge', 'brave', 'vivaldi', 'opera'],
    service: 'meet',
    host: 'meet.google.com',
    // Meet's class names are generated and change between releases. To be read from a live
    // call on a Mac (Accessibility Inspector) and filled in, or set in speaker-watch.json.
    speakingClasses: [],
    tileClasses: [],
    nameClasses: [],
    nameAttributes: ['AXDescription', 'AXTitle', 'AXValue'],
    selfMarkers: ['(You)'],
    verified: false,
  },
  { id: 'zoom', appIds: ['zoom'], speakingClasses: [], tileClasses: [], nameClasses: [], nameAttributes: ['AXDescription', 'AXTitle'], selfMarkers: ['(Me)', '(You)'], verified: false },
  { id: 'teams', appIds: ['teams'], speakingClasses: [], tileClasses: [], nameClasses: [], nameAttributes: ['AXDescription', 'AXTitle'], selfMarkers: ['(You)'], verified: false },
  { id: 'slack-huddle', appIds: ['slack'], speakingClasses: [], tileClasses: [], nameClasses: [], nameAttributes: ['AXDescription', 'AXTitle'], selfMarkers: ['(you)'], verified: false },
]

const strings = (value: unknown, limit = 40): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()).slice(0, limit) : []

/** A self marker is a bracketed word or two, like "(You)" or "[me]"; a bare word would match names. */
export function isSelfMarker(marker: string): boolean {
  return /^(\([^()]+\)|\[[^[\]]+\])$/.test(marker.trim())
}

/**
 * The name without the user's marker, when it ends with one ("Priya (You)" → "Priya"); `null` when
 * it does not. The marker must be the whole end of the name, after a space or on its own. The
 * macOS helper does the same (`selfName(in:markers:)` in `main.swift`).
 */
export function stripSelfMarker(name: string, markers: readonly string[]): string | null {
  const trimmed = name.trim()
  for (const marker of markers) {
    if (!isSelfMarker(marker)) continue
    const wanted = marker.trim()
    if (trimmed.length < wanted.length || trimmed.slice(-wanted.length).toLowerCase() !== wanted.toLowerCase()) continue
    const rest = trimmed.slice(0, -wanted.length)
    if (rest === '' || /\s$/u.test(rest)) return rest.trim()
  }
  return null
}

/**
 * Reads rules from a user-edited file, checking every field. Entries with an `id` that matches a
 * shipped rule replace it; others are added. Anything malformed is ignored.
 */
export function mergeWatchRules(base: readonly SpeakerWatchRule[], overrides: unknown): SpeakerWatchRule[] {
  const rules = new Map(base.map((rule) => [rule.id, rule]))
  const list = Array.isArray(overrides) ? overrides : typeof overrides === 'object' && overrides !== null ? (overrides as { rules?: unknown }).rules : null
  if (!Array.isArray(list)) return [...rules.values()]
  for (const entry of list.slice(0, 50)) {
    if (typeof entry !== 'object' || entry === null) continue
    const fields = entry as Record<string, unknown>
    if (typeof fields.id !== 'string' || !fields.id.trim()) continue
    const previous = rules.get(fields.id)
    const attributes = strings(fields.nameAttributes).filter((name): name is SpeakerWatchRule['nameAttributes'][number] =>
      ['AXDescription', 'AXTitle', 'AXValue'].includes(name),
    )
    const rule: SpeakerWatchRule = {
      id: fields.id,
      appIds: fields.appIds !== undefined ? strings(fields.appIds) : (previous?.appIds ?? []),
      service: typeof fields.service === 'string' ? (fields.service as CallService) : previous?.service,
      host: typeof fields.host === 'string' ? fields.host : previous?.host,
      speakingClasses: fields.speakingClasses !== undefined ? strings(fields.speakingClasses) : (previous?.speakingClasses ?? []),
      tileClasses: fields.tileClasses !== undefined ? strings(fields.tileClasses) : (previous?.tileClasses ?? []),
      nameClasses: fields.nameClasses !== undefined ? strings(fields.nameClasses) : (previous?.nameClasses ?? []),
      nameAttributes: attributes.length > 0 ? attributes : (previous?.nameAttributes ?? ['AXDescription', 'AXTitle', 'AXValue']),
      selfMarkers: fields.selfMarkers !== undefined ? strings(fields.selfMarkers).filter(isSelfMarker) : (previous?.selfMarkers ?? []),
      verified: fields.verified === true,
    }
    rules.set(rule.id, rule)
  }
  return [...rules.values()]
}

/** The rule for a call, if one applies and is filled in. */
export function watchRuleFor(
  call: { appId: string; service: CallService | null },
  rules: readonly SpeakerWatchRule[] = SPEAKER_WATCH_RULES,
): SpeakerWatchRule | null {
  return (
    rules.find(
      (rule) => rule.speakingClasses.length > 0 && rule.appIds.includes(call.appId) && (rule.service === undefined || rule.service === call.service),
    ) ?? null
  )
}
