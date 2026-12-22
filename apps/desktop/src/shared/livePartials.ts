import type { Speaker } from '@undertone/core/types'

/** Text of turns still being transcribed in a live meeting, keyed by {@link partialKey}. */
export type LivePartials = Record<string, { speaker: Speaker; text: string }>

/**
 * Each channel of a meeting is its own stream with its own turns, so a turn is known by its
 * channel and its id together; two channels can both have a `turn-1`.
 */
export const partialKey = (speaker: Speaker, turnId: string): string => `${speaker}:${turnId}`

/** The live lines after a `meetings:partial`: new text shows or replaces a line, empty text removes it. */
export function applyPartial(current: LivePartials, speaker: Speaker, turnId: string, text: string): LivePartials {
  const key = partialKey(speaker, turnId)
  const next = { ...current }
  if (text) next[key] = { speaker, text }
  else delete next[key]
  return next
}
