import type { Prompt } from '../prompts'

/** One line of what was said, with who said it. */
export interface TranscriptLine {
  speaker: string
  text: string
}

/** The most transcript sent: about a minute of speech. */
const MAX_CHARS = 2500

const END_VOTE_SYSTEM = `You help a note-taking app decide whether a call has just ended. You see the last minute or so of the call's transcript. "Me" is the person recording; "Others" is everyone else.

Answer ENDED if the conversation has clearly wrapped up: goodbyes have been said, people are leaving, or the talk has stopped with a closing remark. Answer ONGOING if the conversation is still going, has only paused, or the goodbyes are about a later meeting or someone else leaving while the rest carry on. When unsure, answer ONGOING.

Reply with exactly one word: ENDED or ONGOING.`

/** Asks the cleanup model whether the call is over, from the end of its transcript. */
export function buildEndVotePrompt(lines: TranscriptLine[]): Prompt {
  let transcript = lines
    .map((line) => `${line.speaker}: ${line.text.trim()}`)
    .filter((line) => line.length > 0)
    .join('\n')
  if (transcript.length > MAX_CHARS) transcript = transcript.slice(transcript.length - MAX_CHARS)
  return {
    system: END_VOTE_SYSTEM,
    user: `<transcript>\n${transcript || '(nothing was said)'}\n</transcript>\n\nHas the call ended?`,
  }
}

/** `true` only for a clear ENDED; anything else keeps recording. */
export function parseEndVote(answer: string): boolean {
  const words = answer.trim().toUpperCase().match(/\b(ENDED|ONGOING)\b/g) ?? []
  return words.length > 0 && words.every((word) => word === 'ENDED')
}
