import type { Prompt } from './prompt'

const VOICE_PROFILE_SYSTEM = `You study samples of one person's own writing and describe how they write, so that another writer could match their voice. Respond with the description only, as a few short bullet points and no heading.

Cover, where the samples show it:
- sentence length and rhythm;
- vocabulary: plain or elaborate, recurring words and phrases, jargon, contractions;
- punctuation and capitalisation habits, including exclamation marks, emoji, dashes and lists;
- how they open and close: greetings and sign-offs;
- overall tone and formality.

Describe habits, not content. Do not repeat names, addresses, numbers or anything else personal from the samples. Keep it under 120 words.`

/** Asks for a short description of the user's writing voice, built from their own samples. */
export function buildVoiceProfilePrompt(samples: string[]): Prompt {
  const parts = samples
    .map((sample) => sample.trim())
    .filter(Boolean)
    .map((sample, index) => `<sample n="${index + 1}">\n${sample}\n</sample>`)
  return { system: VOICE_PROFILE_SYSTEM, user: `<samples>\n${parts.join('\n')}\n</samples>` }
}

const FORMALITY_SYSTEM = `You are given messages a person recently sent in one chat conversation. Judge how they write in this conversation and pick the style that matches it best:
- formal: complete sentences, standard capitalisation, full punctuation;
- casual: conversational, standard capitalisation, light punctuation;
- veryCasual: mostly lower-case, little or no punctuation;
- excited: upbeat, with frequent exclamation marks.

Respond with exactly one of these words and nothing else: formal, casual, veryCasual, excited. If the messages give too little to go on, respond with: unknown.`

/** Asks which style matches the messages the user sent in the conversation on screen. */
export function buildFormalityPrompt(messages: string[]): Prompt {
  const parts = messages
    .map((message) => message.trim())
    .filter(Boolean)
    .map((message) => `<message>\n${message}\n</message>`)
  return { system: FORMALITY_SYSTEM, user: `<sent_messages>\n${parts.join('\n')}\n</sent_messages>` }
}
