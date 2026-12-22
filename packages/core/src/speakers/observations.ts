import type { Span } from './separation'

// Live names: while a call is recorded, the macOS helper reads who the meeting app shows as
// talking, every half second. Each report is kept as an observation; a name counts as talking
// from a report until the next report without it, and for at most 1.5 s after it was last seen.

/** A name stops counting this long after it was last reported. */
export const OBSERVATION_STALE_MS = 1_500
/** A voice takes a live name when that name was showing for at least this share of its speech. */
export const LIVE_NAME_SHARE = 0.6
/** How often the helper looks. */
export const SPEAKER_POLL_MS = 500

/** One report: who the meeting app showed as talking at a moment of the meeting. */
export interface SpeakerObservation {
  /** Meeting time. */
  atMs: number
  speaking: string[]
}

/** What the helper sends: the names shown as talking, and the user's own name if the app marks it. */
export interface SpeakerReport {
  speaking: string[]
  self: string | null
}

const MAX_NAME = 60
/** Labels meeting apps add to a name tile; never part of the name. */
const DECORATIONS = /\s*[([](?:you|me|host|co-?host|guest|presenting|presentation|organi[sz]er|external|muted|pinned)[)\]]\s*/gi
const NOT_NAMES = new Set(['you', 'me', 'presentation', 'presenting', 'speaking', 'unknown', 'guest', 'participant', 'others'])

/** A name as shown in a meeting app, tidied: decorations dropped, space collapsed. `null` if it is not a name. */
export function cleanObservedName(raw: string): string | null {
  let name = raw.replace(DECORATIONS, ' ').replace(/\s+is (?:speaking|talking|presenting)\.?$/i, '')
  name = name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, '').replace(/\s+/g, ' ').trim()
  if (!name || name.length > MAX_NAME || NOT_NAMES.has(name.toLowerCase())) return null
  if (!/\p{L}/u.test(name)) return null
  return name
}

/** Checks a report from the helper, which is another process. */
export function parseSpeakerReport(value: unknown): SpeakerReport | null {
  if (typeof value !== 'object' || value === null) return null
  const fields = value as Record<string, unknown>
  if (!Array.isArray(fields.speaking)) return null
  const self = typeof fields.self === 'string' ? cleanObservedName(fields.self) : null
  const speaking = [
    ...new Set(
      fields.speaking
        .slice(0, 20)
        .filter((name): name is string => typeof name === 'string')
        .map(cleanObservedName)
        .filter((name): name is string => name !== null && name !== self),
    ),
  ]
  return { speaking, self }
}

/** When each name counted as talking, as merged spans. */
export function nameSpans(observations: readonly SpeakerObservation[], staleMs = OBSERVATION_STALE_MS): Map<string, Span[]> {
  const sorted = [...observations].sort((a, b) => a.atMs - b.atMs)
  const spans = new Map<string, Span[]>()
  for (const [index, observation] of sorted.entries()) {
    const next = sorted[index + 1]?.atMs ?? Number.POSITIVE_INFINITY
    const endMs = Math.min(observation.atMs + staleMs, Math.max(next, observation.atMs))
    for (const name of observation.speaking) {
      const list = spans.get(name) ?? []
      const last = list.at(-1)
      if (last && observation.atMs <= last.endMs) last.endMs = Math.max(last.endMs, endMs)
      else list.push({ startMs: observation.atMs, endMs })
      spans.set(name, list)
    }
  }
  return spans
}

/** Total length of the overlap between two sets of spans. */
export function overlapMs(a: readonly Span[], b: readonly Span[]): number {
  let total = 0
  for (const x of a) {
    for (const y of b) {
      const start = Math.max(x.startMs, y.startMs)
      const end = Math.min(x.endMs, y.endMs)
      if (end > start) total += end - start
    }
  }
  return total
}

const length = (spans: readonly Span[]): number => spans.reduce((total, span) => total + Math.max(0, span.endMs - span.startMs), 0)

/**
 * Names voices from live observations: a voice takes the name that was showing for at least
 * `share` of its speaking time. A name goes to one voice only, the one it fits best.
 */
export function voteLiveNames(
  voices: readonly { key: string; spans: readonly Span[] }[],
  observations: readonly SpeakerObservation[],
  options: { share?: number; exclude?: readonly string[] } = {},
): Map<string, string> {
  const share = options.share ?? LIVE_NAME_SHARE
  const excluded = new Set((options.exclude ?? []).map((name) => name.toLowerCase()))
  const byName = nameSpans(observations)
  const candidates: { key: string; name: string; fraction: number }[] = []
  for (const voice of voices) {
    const total = length(voice.spans)
    if (total <= 0) continue
    for (const [name, spans] of byName) {
      if (excluded.has(name.toLowerCase())) continue
      const fraction = overlapMs(voice.spans, spans) / total
      if (fraction >= share) candidates.push({ key: voice.key, name, fraction })
    }
  }
  candidates.sort((a, b) => b.fraction - a.fraction)
  const result = new Map<string, string>()
  const taken = new Set<string>()
  for (const candidate of candidates) {
    if (result.has(candidate.key) || taken.has(candidate.name)) continue
    result.set(candidate.key, candidate.name)
    taken.add(candidate.name)
  }
  return result
}

/** The live name for one line said during the meeting, if one was showing for most of it. */
export function liveNameFor(span: Span, observations: readonly SpeakerObservation[], exclude: readonly string[] = []): string | null {
  return voteLiveNames([{ key: 'line', spans: [span] }], observations, { exclude }).get('line') ?? null
}
