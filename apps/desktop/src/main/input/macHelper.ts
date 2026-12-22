import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { MicHolder, ProgramIdentity, WindowInfo } from '@undertone/core/calls'
import { isSelfMarker, parseSpeakerReport, type SpeakerReport, type SpeakerWatchRule } from '@undertone/core/speakers'
import type { Conversation } from '@undertone/core/style'
import type { AppContext, KeyCode } from '@undertone/core/types'
import { parseFullScreenReport, type ScreenRect } from '../fullScreenSpaces'

const MAX_QUICK_EXITS = 3
const QUICK_EXIT_MS = 2000

type HelperMessage =
  | { event: 'ready' }
  | { event: 'key'; code: KeyCode; down: boolean }
  | { event: 'speakers'; speaking: unknown; self?: unknown }
  | { event: 'fullScreen'; fullScreen?: unknown; displays?: unknown }
  | { event: 'spaceSwitch'; phase?: unknown }
  | { id: number; result: unknown }

/**
 * Talks to the optional native macOS helper (see `native/mac-helper`), which reports the Fn key
 * and reads the focused text field through the Accessibility API. Both are out of reach of the
 * cross-platform key hook. The protocol is one JSON object per line in each direction.
 */
export class MacHelper {
  private child: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private startedAt = 0
  /** Consecutive launches that died almost immediately. */
  private quickExits = 0
  private readonly pending = new Map<number, (result: unknown) => void>()
  private speakerListener: ((report: SpeakerReport) => void) | null = null
  private fullScreenListener: ((displays: ScreenRect[]) => void) | null = null
  /**
   * The latest full-screen report. The helper sends its first one at launch, which can be before
   * anyone listens, and after that only changes; a listener added later gets this at once.
   */
  private lastFullScreen: ScreenRect[] = []
  private spaceSwitchListener: ((phase: 'start' | 'settled') => void) | null = null
  /** The watch to resume if the helper restarts mid-meeting. */
  private watch: Record<string, unknown> | null = null

  constructor(
    private readonly binaryPath: string,
    private readonly onKey: (code: KeyCode, down: boolean) => void,
  ) {}

  get running(): boolean {
    return this.child !== null
  }

  /** Launches the helper if it has been built. Returns whether it is now running. */
  start(): boolean {
    if (this.child) return true
    // A helper that keeps dying on launch is not going to start working; stop relaunching it.
    if (this.quickExits >= MAX_QUICK_EXITS || !existsSync(this.binaryPath)) return false
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(this.binaryPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch {
      return false
    }
    this.child = child
    this.startedAt = Date.now()
    createInterface({ input: child.stdout }).on('line', (line) => this.handleLine(line))
    child.stderr.on('data', (chunk: Buffer) => console.warn('[mac-helper]', chunk.toString().trimEnd()))
    child.on('error', () => this.handleExit(child))
    child.on('exit', () => this.handleExit(child))
    return true
  }

  stop(): void {
    this.child?.kill()
  }

  /** The frontmost app and the text before the cursor, or `null` if the helper did not answer in time. */
  async context(timeoutMs = 250): Promise<AppContext | null> {
    const result = await this.request('context', timeoutMs)
    if (typeof result !== 'object' || result === null) return null
    const fields = result as Record<string, unknown>
    const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
    return {
      app: text(fields.app),
      bundleId: text(fields.bundleId),
      textBeforeCursor: text(fields.textBeforeCursor),
    }
  }

  /**
   * Your own recent messages in the focused Messages or WhatsApp conversation, newest last, or
   * `null` when another app is in front, nothing could be read or the helper did not answer.
   */
  async conversation(limit = 12, timeoutMs = 600): Promise<Conversation | null> {
    const result = await this.request('conversation', timeoutMs, { limit })
    return parseConversation(result, limit)
  }

  /**
   * Which programs are recording from an input, with bundle id and pid (macOS 14.4 and later).
   * On older systems `holders` is `null`, and only whether the microphone is in use somewhere
   * and the app in front are known. `null` if the helper did not answer.
   */
  async micHolders(timeoutMs = 800): Promise<{ holders: MicHolder[] | null; micInUse: boolean | null; frontmost: ProgramIdentity | null } | null> {
    return parseMicReport(await this.request('micHolders', timeoutMs))
  }

  /** Titles, and browser addresses, of the windows of the given apps that are running. */
  async callWindows(bundleIds: string[], timeoutMs = 1200): Promise<WindowInfo[] | null> {
    return parseCallWindows(await this.request('callWindows', timeoutMs, { bundleIds }))
  }

  /**
   * Puts text on the pasteboard marked transient and concealed (the nspasteboard.org markers), so
   * clipboard history apps do not record it. False if the helper did not write it in time.
   */
  async writeTransientText(text: string, timeoutMs = 400): Promise<boolean> {
    return (await this.request('pasteboard.writeTransient', timeoutMs, { text })) === true
  }

  /**
   * Silences the sound output (mutes the default device, or turns it down when it cannot be
   * muted). Returns what was changed, to hand back to `restoreOutput`, or `null` when nothing
   * was: already muted, not possible, or the helper did not answer.
   */
  async quietOutput(timeoutMs = 600): Promise<QuietedOutput | null> {
    return parseQuietedOutput(await this.request('output.quiet', timeoutMs))
  }

  /**
   * Gives the sound back, leaving anything the user changed meanwhile alone. Pass `quieted` to
   * undo a change made before the app or helper last stopped; without it, the helper restores
   * what it silenced itself.
   */
  async restoreOutput(quieted?: QuietedOutput, timeoutMs = 600): Promise<boolean> {
    return (await this.request('output.restore', timeoutMs, quieted ? { quieted } : {})) === true
  }

  /** Where reports of who is talking in a meeting app go. */
  onSpeakers(listener: ((report: SpeakerReport) => void) | null): void {
    this.speakerListener = listener
  }

  /**
   * Where reports of which displays show a full-screen app go: the bounds of each such display.
   * The helper sends one at launch and then on every change; an empty list once it has exited.
   */
  /** Told when a Space switch starts and when the windows have settled after it. */
  onSpaceSwitch(listener: ((phase: 'start' | 'settled') => void) | null): void {
    this.spaceSwitchListener = listener
  }

  onFullScreen(listener: ((displays: ScreenRect[]) => void) | null): void {
    this.fullScreenListener = listener
    listener?.(this.lastFullScreen)
  }

  /**
   * Asks the helper to report, every half second, who the meeting app shows as talking, read
   * through its accessibility tree as the rule describes. False if the helper refused or is not running.
   */
  async watchSpeakers(rule: SpeakerWatchRule, bundleIds: string[], timeoutMs = 1500): Promise<boolean> {
    this.watch = {
      bundleIds,
      host: rule.host ?? null,
      speakingClasses: rule.speakingClasses,
      tileClasses: rule.tileClasses,
      nameClasses: rule.nameClasses,
      nameAttributes: rule.nameAttributes,
      // Only bracketed markers, matched as the whole end of a name ("(You)", never a bare "You").
      selfMarkers: rule.selfMarkers.filter(isSelfMarker),
    }
    const result = await this.request('speakers.watch', timeoutMs, this.watch)
    return typeof result === 'object' && result !== null && (result as { watching?: unknown }).watching === true
  }

  unwatchSpeakers(): void {
    this.watch = null
    void this.request('speakers.unwatch', 500)
  }

  private request(cmd: string, timeoutMs: number, params: Record<string, unknown> = {}): Promise<unknown> {
    const child = this.child
    if (!child) return Promise.resolve(null)
    const id = this.nextId++
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve(null)
      }, timeoutMs)
      this.pending.set(id, (result) => {
        clearTimeout(timer)
        resolve(result)
      })
      child.stdin.write(`${JSON.stringify({ ...params, id, cmd })}\n`)
    })
  }

  private handleLine(line: string): void {
    let message: HelperMessage
    try {
      message = JSON.parse(line) as HelperMessage
    } catch {
      return
    }
    if ('event' in message) {
      if (message.event === 'key') this.onKey(message.code, message.down)
      else if (message.event === 'speakers') {
        const report = parseSpeakerReport(message)
        if (report) this.speakerListener?.(report)
      } else if (message.event === 'fullScreen') {
        const displays = parseFullScreenReport(message)
        if (displays) {
          this.lastFullScreen = displays
          this.fullScreenListener?.(displays)
        }
      } else if (message.event === 'spaceSwitch') {
        if (message.phase === 'start' || message.phase === 'settled') this.spaceSwitchListener?.(message.phase)
      } else if (message.event === 'ready' && this.watch) {
        // A helper that restarted mid-meeting picks the watch back up.
        void this.request('speakers.watch', 1500, this.watch)
      }
      return
    }
    const resolve = this.pending.get(message.id)
    if (resolve) {
      this.pending.delete(message.id)
      resolve(message.result)
    }
  }

  private handleExit(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return
    this.child = null
    this.quickExits = Date.now() - this.startedAt < QUICK_EXIT_MS ? this.quickExits + 1 : 0
    for (const resolve of this.pending.values()) resolve(null)
    this.pending.clear()
    // Its key-up will never arrive now, so do not leave Fn looking held.
    this.onKey('Fn', false)
    // Nothing reports Space switches any more; assume the normal desktop rather than a stale answer.
    this.lastFullScreen = []
    this.fullScreenListener?.([])
    this.spaceSwitchListener?.('settled')
  }
}

/** Longest message kept; the formality of a chat shows in far less. */
const MAX_MESSAGE_CHARS = 500

/** Checks the helper's `conversation` answer, which comes from another process. */
export function parseConversation(result: unknown, limit = 12): Conversation | null {
  if (typeof result !== 'object' || result === null) return null
  const fields = result as Record<string, unknown>
  if (typeof fields.app !== 'string' || !Array.isArray(fields.messages)) return null
  const messages = fields.messages
    .filter((message): message is string => typeof message === 'string')
    .map((message) => message.trim().slice(0, MAX_MESSAGE_CHARS))
    .filter(Boolean)
    .slice(-limit)
  if (messages.length === 0) return null
  return { app: fields.app, title: typeof fields.title === 'string' ? fields.title : '', messages }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)
const pidOf = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null)

function program(value: unknown): (ProgramIdentity & { pid: number | null }) | null {
  if (typeof value !== 'object' || value === null) return null
  const fields = value as Record<string, unknown>
  const bundleId = text(fields.bundleId)
  const name = text(fields.name)
  if (!bundleId && !name) return null
  return { bundleId, name, pid: pidOf(fields.pid) }
}

/** Checks the helper's `micHolders` answer. */
export function parseMicReport(
  result: unknown,
): { holders: MicHolder[] | null; micInUse: boolean | null; frontmost: ProgramIdentity | null } | null {
  if (typeof result !== 'object' || result === null) return null
  const fields = result as Record<string, unknown>
  const holders = Array.isArray(fields.processes)
    ? fields.processes.map(program).filter((holder): holder is NonNullable<typeof holder> => holder !== null)
    : null
  return {
    holders,
    micInUse: typeof fields.inUse === 'boolean' ? fields.inUse : null,
    frontmost: program(fields.frontmost),
  }
}

/** Checks the helper's `callWindows` answer. */
export function parseCallWindows(result: unknown): WindowInfo[] | null {
  if (typeof result !== 'object' || result === null) return null
  const windows = (result as Record<string, unknown>).windows
  if (!Array.isArray(windows)) return null
  const parsed: WindowInfo[] = []
  for (const window of windows.slice(0, 200)) {
    const owner = program(window)
    const fields = window as Record<string, unknown>
    const title = typeof fields.title === 'string' ? fields.title.slice(0, 500) : ''
    const url = text(fields.url)
    if (!owner || (!title && !url)) continue
    parsed.push({ ...owner, title, url: url ? url.slice(0, 2000) : null })
  }
  return parsed
}

/** What the helper changed to silence the sound output, as it reports it. */
export interface QuietedOutput {
  /** Core Audio device UID. */
  device: string
  method: 'mute' | 'volume'
  /** 0 is the whole device, 1… single channels. */
  elements: number[]
  /** The volumes the elements had, for `volume`. */
  volumes?: number[]
}

export function parseQuietedOutput(value: unknown): QuietedOutput | null {
  if (typeof value !== 'object' || value === null) return null
  const fields = value as Record<string, unknown>
  const numbers = (list: unknown): number[] | null =>
    Array.isArray(list) && list.every((item) => typeof item === 'number' && Number.isFinite(item)) ? (list as number[]) : null
  const elements = numbers(fields.elements)
  if (typeof fields.device !== 'string' || !fields.device || !elements?.length) return null
  if (fields.method === 'mute') return { device: fields.device, method: 'mute', elements }
  const volumes = numbers(fields.volumes)
  if (fields.method === 'volume' && volumes?.length === elements.length) return { device: fields.device, method: 'volume', elements, volumes }
  return null
}
