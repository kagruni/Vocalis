import type { Prompt } from '../prompts/prompt'
import type { SpeakerNameSource } from '../types'
import { formatTimestamp } from '../meetings/notes'
import { voteLiveNames, type SpeakerObservation } from './observations'
import type { SeparatedSegment, SeparatedVoice } from './separation'

// Who each separated voice is. In order of preference: the name the meeting app showed while
// they talked (live), a remembered voice the model matched, a name the language model reads from
// the transcript, and otherwise "Speaker N".

/** The name a voice ends up with, and where it came from. */
export interface VoiceName {
  key: string
  /** "Speaker 1", "Speaker 2"… in order of first appearance; shown when no name is known. */
  label: string
  name: string | null
  /** For a remembered voice: the host's id for it (a person id). */
  personId: string | null
  source: Extract<SpeakerNameSource, 'live' | 'voice' | 'suggested'> | null
}

/** Numbers voices in order of first appearance and names the ones that can be named without the model. */
export function nameVoices(input: {
  voices: readonly SeparatedVoice[]
  segments: readonly SeparatedSegment[]
  observations: readonly SpeakerObservation[]
  /** The user's own name as the meeting app showed it, never given to another voice. */
  selfNames?: readonly string[]
}): VoiceName[] {
  const ordered = [...input.voices].sort((a, b) => a.firstMs - b.firstMs || a.key.localeCompare(b.key))
  const spans = ordered.map((voice) => ({
    key: voice.key,
    spans: input.segments.filter((segment) => segment.voice === voice.key).map(({ startMs, endMs }) => ({ startMs, endMs })),
  }))
  const live = voteLiveNames(spans, input.observations, { exclude: input.selfNames ?? [] })
  return ordered.map((voice, index) => {
    const label = `Speaker ${index + 1}`
    const liveName = live.get(voice.key)
    if (liveName) return { key: voice.key, label, name: liveName, personId: null, source: 'live' }
    if (voice.rememberedId) return { key: voice.key, label, name: null, personId: voice.rememberedId, source: 'voice' }
    return { key: voice.key, label, name: null, personId: null, source: null }
  })
}

/** Adds the model's suggestions to voices still without a name; a name is never given twice. */
export function applySuggestions(names: readonly VoiceName[], suggestions: ReadonlyMap<string, string>, takenNames: readonly string[] = []): VoiceName[] {
  const taken = new Set([...takenNames, ...names.map((voice) => voice.name).filter((name): name is string => !!name)].map((name) => name.toLowerCase()))
  return names.map((voice) => {
    if (voice.name || voice.personId) return voice
    const suggested = suggestions.get(voice.label)
    if (!suggested || taken.has(suggested.toLowerCase())) return voice
    taken.add(suggested.toLowerCase())
    return { ...voice, name: suggested, source: 'suggested' }
  })
}

const SUGGEST_SYSTEM = `You work out who is speaking in a meeting transcript. The person who recorded the meeting is "Me". The other voices were told apart by a speech model and are labelled "Speaker 1", "Speaker 2" and so on; some may already have names.

Name a labelled voice only when the transcript makes it clear: they introduce themselves ("Hi, it's Priya"), they are answered by name ("Thanks, Priya" right after they spoke), or a turn is handed to them by name and they then speak. Be careful with direction: a name said in a line usually refers to someone else, not to whoever said it. When the evidence matches the first name of someone on the attendee list, give that attendee's full name as written there. Never name a voice "Me", and never give one name to two voices. When unsure, leave the voice out; a wrong name is worse than none.

Reply with JSON only, in exactly this shape:
{"speakers":[{"label":"Speaker 2","name":"Priya Patel","evidence":"Me: thanks, Priya"}]}
Use {"speakers":[]} when no voice can be named.`

/** Longest transcript sent; the start of a meeting is where people greet and introduce each other. */
const MAX_TRANSCRIPT_CHARS = 24_000

export interface SuggestionLine {
  /** "Me", "Speaker 2" or a name already known. */
  speaker: string
  startMs: number
  text: string
}

/** The request for name suggestions. */
export function buildSpeakerSuggestionPrompt(input: {
  lines: readonly SuggestionLine[]
  /** The labels to name ("Speaker 1"…). */
  unnamed: readonly string[]
  attendees: readonly string[]
  /** Names already given to voices. */
  known?: readonly string[]
}): Prompt {
  let transcript = ''
  for (const line of input.lines) {
    const next = `[${formatTimestamp(line.startMs)}] ${line.speaker}: ${line.text.replace(/\s+/g, ' ').trim()}\n`
    if (transcript.length + next.length > MAX_TRANSCRIPT_CHARS) {
      transcript += '[…the rest of the transcript is left out…]\n'
      break
    }
    transcript += next
  }
  const header = [`Voices to name: ${input.unnamed.join(', ')}`]
  if (input.attendees.length > 0) header.push(`Attendees: ${input.attendees.join(', ')}`)
  if (input.known && input.known.length > 0) header.push(`Already named: ${input.known.join(', ')}`)
  return { system: SUGGEST_SYSTEM, user: `<meeting>\n${header.join('\n')}\n</meeting>\n\n<transcript>\n${transcript.trimEnd()}\n</transcript>` }
}

const MAX_NAME = 60

/** Reads the model's suggestions: label → name, for labels that were asked about. Never throws. */
export function parseSpeakerSuggestions(reply: string, unnamed: readonly string[]): Map<string, string> {
  const result = new Map<string, string>()
  const start = reply.indexOf('{')
  const end = reply.lastIndexOf('}')
  if (start === -1 || end <= start) return result
  let parsed: unknown
  try {
    parsed = JSON.parse(reply.slice(start, end + 1))
  } catch {
    return result
  }
  const list = (parsed as { speakers?: unknown })?.speakers
  if (!Array.isArray(list)) return result
  const wanted = new Map(unnamed.map((label) => [label.toLowerCase(), label]))
  const used = new Set<string>()
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) continue
    const { label, name } = entry as { label?: unknown; name?: unknown }
    if (typeof label !== 'string' || typeof name !== 'string') continue
    const key = wanted.get(label.trim().toLowerCase())
    const clean = name.replace(/\s+/g, ' ').trim()
    if (!key || !clean || clean.length > MAX_NAME || /^(me|you|unknown|speaker \d+)$/i.test(clean) || !/\p{L}/u.test(clean)) continue
    if (used.has(clean.toLowerCase()) || result.has(key)) continue
    used.add(clean.toLowerCase())
    result.set(key, clean)
  }
  return result
}
