import { buildFormalityPrompt } from '../prompts/style'
import type { CompletionOptions, LanguageModel } from '../providers/languageModel'
import type { StyleId } from '../types'

/** Your own recent messages in the chat on screen, as the macOS helper reads them. */
export interface Conversation {
  app: string
  /** The window or conversation title, which tells one chat from another. */
  title: string
  messages: string[]
}

/** A detected style is reused for this long in the same conversation. */
export const STYLE_CACHE_MS = 10 * 60_000

/** Fewer sent messages than this say too little about how formal a chat is. */
export const MIN_DETECTION_MESSAGES = 2

/** Only the most recent messages are rated. */
export const MAX_DETECTION_MESSAGES = 12

/**
 * The formality call's own time limit. The pipeline waits far less than this (see
 * `STYLE_GRACE_MS` in the desktop pipeline); a later answer still fills the cache.
 */
export const FORMALITY_TIMEOUT_MS = 5_000

/** Apps whose conversations are read, matched against the app name or bundle id. */
const CHAT_APPS = ['com.apple.mobilesms', 'messages', 'net.whatsapp.whatsapp', 'whatsapp']

/** Whether style detection can read this app's conversations. */
export function isDetectableChatApp(app: string | null, bundleId: string | null): boolean {
  const names = [app, bundleId].filter((value): value is string => !!value).map((value) => value.toLowerCase())
  return names.some((name) => CHAT_APPS.some((fragment) => name === fragment || name.includes(fragment)))
}

/** Reads the model's one-word answer. */
export function parseFormalityAnswer(answer: string): StyleId | null {
  const word = answer.trim().toLowerCase().replace(/[^a-z]/g, '')
  if (word === 'formal' || word === 'casual' || word === 'excited') return word
  if (word === 'verycasual') return 'veryCasual'
  return null
}

/**
 * Picks the style the user writes in, in the conversation on screen, and remembers it per
 * conversation for {@link STYLE_CACHE_MS}. Every failure means "no opinion", so dictation goes
 * on with the style from the settings.
 *
 * A conversation is told apart by its app and title and by the messages themselves: some apps
 * show the same window title for every chat, so a cached rating is only reused when the chat on
 * screen shares most of its recent sent messages with the one that was rated. Sending a new
 * message keeps the rest in common, so the rating survives it.
 */
export class StyleDetector {
  private readonly cache = new Map<string, CachedRating[]>()

  constructor(private readonly now: () => number = Date.now) {}

  async detect(
    conversation: Conversation | null,
    model: LanguageModel | null,
    options: CompletionOptions = {},
  ): Promise<StyleId | null> {
    if (!conversation || !model) return null
    const messages = conversation.messages.map((message) => message.trim()).filter(Boolean).slice(-MAX_DETECTION_MESSAGES)
    if (messages.length < MIN_DETECTION_MESSAGES) return null
    const key = `${conversation.app}\u0000${conversation.title}`
    const cached = this.lookup(key, messages)
    if (cached) return cached.style
    let style: StyleId | null
    try {
      const prompt = buildFormalityPrompt(messages)
      style = parseFormalityAnswer(await model.complete(prompt, { effort: 'low', timeoutMs: FORMALITY_TIMEOUT_MS, ...options }))
    } catch (error) {
      if (options.signal?.aborted) throw error
      return null
    }
    this.prune()
    const entries = this.cache.get(key) ?? []
    entries.push({ style, at: this.now(), messages: new Set(messages) })
    this.cache.set(key, entries.slice(-MAX_RATINGS_PER_TITLE))
    return style
  }

  private lookup(key: string, messages: string[]): CachedRating | null {
    const now = this.now()
    const distinct = new Set(messages)
    // Most of the chat on screen must be what was rated: half its distinct messages, and never fewer than two.
    const needed = Math.max(MIN_DETECTION_MESSAGES, Math.ceil(distinct.size / 2))
    const entries = this.cache.get(key) ?? []
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]!
      if (now - entry.at >= STYLE_CACHE_MS) continue
      let shared = 0
      for (const message of distinct) if (entry.messages.has(message)) shared++
      if (shared >= needed) return entry
    }
    return null
  }

  private prune(): void {
    const now = this.now()
    for (const [key, entries] of this.cache) {
      const fresh = entries.filter((entry) => now - entry.at < STYLE_CACHE_MS)
      if (fresh.length === 0) this.cache.delete(key)
      else this.cache.set(key, fresh)
    }
  }
}

interface CachedRating {
  style: StyleId | null
  at: number
  /** The sent messages that were rated: the conversation's fingerprint. */
  messages: Set<string>
}

/** Ratings kept per app and title, for apps that give every chat the same title. */
const MAX_RATINGS_PER_TITLE = 20
