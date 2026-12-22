import type { ScreenImage } from '../types'

/** A request for a language model, in the shape every provider client accepts. */
export interface Prompt {
  /** Stable across requests, so it can be cached. */
  system: string
  /** Everything that varies per dictation. */
  user: string
  /** A picture the user message refers to, for models that can see. */
  image?: ScreenImage
}
