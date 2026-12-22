import type { Prompt } from '../prompts'

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface CompletionOptions {
  signal?: AbortSignal
  /**
   * How hard the model should think. Dictation wants the quickest answer; summarising an
   * hour-long meeting is worth more. Ignored by endpoints that have no such control.
   */
  effort?: 'low' | 'medium' | 'high'
  timeoutMs?: number
}

/** A text model that can run the app's prompts. */
export interface LanguageModel {
  /** Human-readable identity, for status messages. */
  readonly label: string
  complete(prompt: Prompt, options?: CompletionOptions): Promise<string>
  /** A conversation. `turns` alternates and ends with the user's latest message. */
  chat(system: string, turns: ChatTurn[], options?: CompletionOptions): Promise<string>
}
