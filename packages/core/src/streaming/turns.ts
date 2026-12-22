// Bookkeeping for a realtime transcription: which audio belongs to which turn, which server item
// each turn became, and when a turn's final text may be released. Finals are released strictly
// in the order we committed the turns, whatever order the server answers in.

export interface TurnSpan {
  /** Offsets in the recording, from our own sample count. */
  startMs: number
  endMs: number
}

/** Where a turn's final text came from: the stream, the file model standing in, or neither. */
export type FinalVia = 'stream' | 'file' | 'failed'

export interface FinalInfo {
  via: FinalVia
  language: string | null
  /** Why the turn has no text, when `via` is `failed`. */
  error?: string
}

export interface Turn {
  id: string
  /** Our commit order. */
  seq: number
  /** The 16 kHz audio of the turn, kept until its final arrives, so it can be sent as a file instead. */
  audio: Int16Array[]
  samples: number
  /** Set when committed. */
  span: TurnSpan | null
  /** The `event_id` our commit carried, so a refusal naming it lands on this turn. */
  commitEventId: string | null
  /** The server's item for this turn, from `input_audio_buffer.committed`. */
  itemId: string | null
  /** An item whose deltas arrived before any `committed` named it, guessed to be this turn's. */
  provisionalItem: string | null
  result: { text: string; info: FinalInfo } | null
}

export class TurnLedger {
  private seq = 0
  private open: Turn | null = null
  /** Committed and not yet released, in commit order. */
  private queue: Turn[] = []
  /** Committed turns whose `committed` event has not arrived, oldest first. */
  private awaiting: Turn[] = []
  private byItem = new Map<string, Turn>()
  private provisional = new Map<string, Turn>()
  private parts = new Map<string, string[]>()
  private earlyCompletions = new Map<string, { transcript: string; language: string | null }>()
  private earlyFailures = new Map<string, string>()
  /**
   * Items of turns that already have their final (often from the file model). Anything more the
   * server says about them is dropped; it must not be taken for the next turn's.
   */
  private finished = new Set<string>()
  /** Items guessed (from early deltas) to be a finished turn's. Their deltas are dropped until `committed` says otherwise. */
  private finishedGuesses = new Set<string>()

  /** `prefix` names the turns (`turn-1`, …); give each stream of a meeting its own. */
  constructor(private readonly prefix = 'turn') {}

  /** The turn audio is currently going into, if any has arrived since the last commit. */
  get current(): Turn | null {
    return this.open
  }

  /** Committed turns still waiting for a final. */
  get unresolved(): Turn[] {
    return this.queue.filter((turn) => !turn.result)
  }

  /** Committed turns whose `committed` event has not arrived yet. */
  get uncommitted(): Turn[] {
    return [...this.awaiting]
  }

  append(pcm: Int16Array): Turn {
    const turn = this.open ?? this.newTurn()
    this.open = turn
    turn.audio.push(pcm)
    turn.samples += pcm.length
    return turn
  }

  /** Closes the open turn. `null` when no audio arrived since the last commit. */
  commit(span: TurnSpan): Turn | null {
    const turn = this.open
    if (!turn) return null
    this.open = null
    turn.span = span
    turn.commitEventId = `commit-${turn.id}`
    this.queue.push(turn)
    this.awaiting.push(turn)
    return turn
  }

  /** Drops the open turn's audio, which will never be committed. */
  discardOpen(): void {
    const turn = this.open
    if (!turn) return
    if (turn.provisionalItem) this.provisional.delete(turn.provisionalItem)
    this.open = null
  }

  /**
   * The server confirmed a commit. Commits are confirmed in the order they were sent, so the
   * item belongs to the oldest turn still waiting. Returns that turn, with `result` set if its
   * completion had already arrived.
   */
  committed(itemId: string): Turn | null {
    if (this.byItem.has(itemId) || this.finished.has(itemId)) return null
    const turn = this.awaiting.shift()
    if (!turn) return null
    const guessed = this.provisional.get(itemId)
    if (guessed && guessed !== turn) guessed.provisionalItem = null
    if (turn.provisionalItem && turn.provisionalItem !== itemId) this.provisional.delete(turn.provisionalItem)
    this.provisional.delete(itemId)
    this.finishedGuesses.delete(itemId)
    turn.provisionalItem = null
    turn.itemId = itemId
    // Already settled some other way (the file model stood in): nothing more to hear about it.
    if (turn.result) {
      this.finish(itemId)
      return turn
    }
    this.byItem.set(itemId, turn)

    const completion = this.earlyCompletions.get(itemId)
    if (completion) {
      this.earlyCompletions.delete(itemId)
      this.resolve(turn, completion.transcript, { via: 'stream', language: completion.language })
    }
    return turn
  }

  /** Partial text arrived. Returns the turn it belongs to (known or guessed) and its text so far. */
  delta(itemId: string, contentIndex: number, delta: string): { turn: Turn; text: string } | null {
    if (!itemId || this.finished.has(itemId) || this.finishedGuesses.has(itemId)) return null
    const parts = this.parts.get(itemId) ?? []
    parts[contentIndex] = extendPartial(parts[contentIndex] ?? '', delta)
    this.parts.set(itemId, parts)
    const turn = this.byItem.get(itemId) ?? this.guess(itemId)
    if (!turn || turn.result) return null
    return { turn, text: this.textOf(itemId) }
  }

  /** The text heard so far for a turn's item. */
  partialText(turn: Turn): string {
    const item = turn.itemId ?? turn.provisionalItem
    return item ? this.textOf(item) : ''
  }

  /** A final arrived. Returns the turn it resolved, or `null` when it is held until `committed`. */
  completed(itemId: string, transcript: string, language: string | null): Turn | null {
    if (this.finished.has(itemId)) return null
    const turn = this.byItem.get(itemId)
    if (!turn) {
      this.earlyCompletions.set(itemId, { transcript, language })
      return null
    }
    return this.resolve(turn, transcript, { via: 'stream', language }) ? turn : null
  }

  /** The server could not transcribe an item. Returns its turn, or `null` when it is not known yet. */
  failed(itemId: string, message: string): Turn | null {
    if (this.finished.has(itemId)) return null
    const turn = this.byItem.get(itemId)
    if (!turn) {
      this.earlyFailures.set(itemId, message)
      return null
    }
    return turn.result ? null : turn
  }

  /** A failure that arrived before its `committed`, now that the turn is known. */
  takeEarlyFailure(turn: Turn): string | null {
    if (!turn.itemId) return null
    const message = this.earlyFailures.get(turn.itemId) ?? null
    this.earlyFailures.delete(turn.itemId)
    return message
  }

  /**
   * The server refused the commit that carried `eventId`, so no `committed` will come for it.
   * Returns that turn, or `null` when no commit still waiting carried that id.
   */
  rejectCommit(eventId: string): Turn | null {
    const index = this.awaiting.findIndex((turn) => turn.commitEventId === eventId)
    if (index < 0) return null
    const [turn] = this.awaiting.splice(index, 1)
    return turn ?? null
  }

  /**
   * The server refused a commit without saying which (an empty buffer, with no `event_id`).
   * Commits are handled in order, so it is the oldest still waiting. Returns that turn.
   */
  rejectOldestCommit(): Turn | null {
    return this.awaiting.shift() ?? null
  }

  /** Sets a turn's final text. False if it already had one. */
  resolve(turn: Turn, text: string, info: FinalInfo): boolean {
    if (turn.result) return false
    turn.result = { text: text.trim(), info }
    return true
  }

  /** Turns whose finals may be released now: resolved, with every earlier turn released. */
  takeFinals(): Turn[] {
    const ready: Turn[] = []
    while (this.queue[0]?.result) {
      const turn = this.queue.shift() as Turn
      ready.push(turn)
      this.forget(turn)
    }
    return ready
  }

  /** The connection was replaced: item ids from the old one mean nothing on the new one. */
  resetServerState(): void {
    this.awaiting = []
    this.byItem.clear()
    this.provisional.clear()
    this.parts.clear()
    this.earlyCompletions.clear()
    this.earlyFailures.clear()
    this.finished.clear()
    this.finishedGuesses.clear()
    if (this.open) this.open.provisionalItem = null
  }

  private newTurn(): Turn {
    const seq = ++this.seq
    return {
      id: `${this.prefix}-${seq}`,
      seq,
      audio: [],
      samples: 0,
      span: null,
      commitEventId: null,
      itemId: null,
      provisionalItem: null,
      result: null,
    }
  }

  /** The item's turn has its final: forget what was heard of it, and ignore the rest. */
  private finish(itemId: string): void {
    this.finished.add(itemId)
    this.parts.delete(itemId)
    this.earlyCompletions.delete(itemId)
    this.earlyFailures.delete(itemId)
  }

  /**
   * Deltas for an item nobody has claimed: the server works through the buffer in order, so it
   * is the oldest turn that has no item yet, committed or still open.
   */
  private guess(itemId: string): Turn | null {
    const known = this.provisional.get(itemId)
    if (known) return known
    const candidates = this.open ? [...this.awaiting, this.open] : this.awaiting
    const turn = candidates.find((candidate) => !candidate.provisionalItem && !candidate.itemId)
    if (!turn) return null
    turn.provisionalItem = itemId
    this.provisional.set(itemId, turn)
    return turn
  }

  private textOf(itemId: string): string {
    return (this.parts.get(itemId) ?? []).filter((part) => part !== undefined).join('').trim()
  }

  private forget(turn: Turn): void {
    turn.audio = []
    if (turn.itemId) {
      this.byItem.delete(turn.itemId)
      this.finish(turn.itemId)
    }
    if (turn.provisionalItem) {
      // Only a guess: its deltas are dropped, but a completion is still held in case `committed`
      // puts the item on a later turn after all.
      this.provisional.delete(turn.provisionalItem)
      this.parts.delete(turn.provisionalItem)
      this.finishedGuesses.add(turn.provisionalItem)
      turn.provisionalItem = null
    }
    // A released turn stays in `awaiting`: its `committed` may still arrive, and skipping it
    // would pin the next turn's item on the wrong turn.
  }
}

/**
 * Adds a delta to the text heard so far. Deltas normally carry only new text, but a service may
 * restate the whole text so far, revised. A delta is taken as such a restatement, and replaces
 * the text rather than being added to it, when the text so far is at least two words and the
 * delta begins with it (ignoring case, punctuation and spacing). A single word is not enough:
 * `the` followed by ` theory` is ordinary new text. This only shapes the grey live line; the
 * saved text is the `completed` transcript.
 */
export function extendPartial(sofar: string, delta: string): string {
  const before = normalize(sofar)
  if (before.includes(' ') && normalize(delta).startsWith(before)) return delta.trimStart()
  return sofar + delta
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}
