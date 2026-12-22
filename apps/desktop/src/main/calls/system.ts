import { execFile, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  CALL_APPS,
  identifyCallApp,
  type CallObservation,
  type MicHolder,
  type ProgramIdentity,
  type WindowInfo,
} from '@undertone/core/calls'
import type { Platform } from '@undertone/core/types'
import { parseConsentStore, parsePactlJson, parsePactlText, parseWindowsTitles, parseWmctrl, parseXdotoolNames } from './parsers'

// Reading the system for call detection: which programs hold the microphone, and the titles
// of windows that might show a call page. Every tool is optional; a missing one makes that
// part "unknown" rather than an error.

/** Runs a tool and returns what it printed, or `null` if it is missing, failed or took too long. */
export type RunTool = (command: string, args: string[]) => Promise<string | null>

export const TOOL_TIMEOUT_MS = 2500

/** Runs system tools, and stops trying one that is not installed. */
export function toolRunner(): RunTool {
  const missing = new Set<string>()
  return (command, args) => {
    if (missing.has(command)) return Promise.resolve(null)
    return new Promise((resolve) => {
      execFile(
        command,
        args,
        // A tool that hangs is killed outright: one ignoring SIGTERM would hold every later look.
        { timeout: TOOL_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
        (error, stdout) => {
          if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') missing.add(command)
          resolve(error ? null : stdout)
        },
      )
    })
  }
}

/** How the app recognises itself, so that its own recording is never taken for a call. */
export interface OwnProcess {
  /** Every process of this app: Chromium records audio in a utility process of its own. */
  pids(): Set<number>
  /**
   * Lower-case names the app runs under (`vocalis`), only for a program reported without a
   * process id. Never a shared runtime's name such as `electron`: other apps run under that too.
   */
  names: string[]
  /** The app's executable path. */
  executable: string
  /** Whether the app is recording from the microphone itself (dictation or meeting notes). */
  recording?(): boolean
}

export interface MicReport {
  holders: MicHolder[] | null
  micInUse?: boolean | null
  frontmost?: ProgramIdentity | null
}

/** A process's parent, or `null` if it cannot be told. */
export type ParentOf = (pid: number) => number | null

export interface MicMonitor {
  holders(): Promise<MicReport>
}

export interface WindowLister {
  windows(): Promise<WindowInfo[]>
}

/**
 * Whether a program holding the microphone is this app. A program with a process id is this app
 * when it is one of the app's processes or started by one (a recorder it runs); its name does not
 * matter. One without (Windows' record) is told by its executable path, else by name.
 */
export function isOwn(holder: MicHolder, own: OwnProcess, pids = own.pids(), parentOf?: ParentOf): boolean {
  if (holder.pid) return pids.has(holder.pid) || (parentOf ? startedBy(holder.pid, pids, parentOf) : false)
  // Windows names desktop programs by path, with `#` for `\`.
  if (holder.path && holder.path.replace(/#/g, '\\').toLowerCase() === own.executable.toLowerCase()) return true
  const names = [holder.name, holder.displayName].filter((value): value is string => !!value).map((value) => value.toLowerCase())
  return names.some((name) => own.names.includes(name))
}

/** Whether one of `pids` is an ancestor of `pid`. */
export function startedBy(pid: number, pids: Set<number>, parentOf: ParentOf): boolean {
  let current: number | null = pid
  for (let depth = 0; depth < 32 && current !== null && current > 1; depth++) {
    current = parentOf(current)
    if (current !== null && pids.has(current)) return true
  }
  return false
}

/** Linux: a process's parent, from `/proc`. */
export function linuxParentOf(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    // `pid (comm) state ppid …`; the name may itself contain spaces and parentheses.
    const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    return Number.isInteger(ppid) && ppid > 0 ? ppid : null
  } catch {
    return null
  }
}

/** PulseAudio or PipeWire, through `pactl`: every program recording from any input. */
export class PactlMicMonitor implements MicMonitor {
  /** Whether this `pactl` understands `-f json` (added in PulseAudio 16). */
  private json = true

  constructor(
    private readonly run: RunTool,
    private readonly own: OwnProcess,
    private readonly parentOf: ParentOf = linuxParentOf,
  ) {}

  async holders(): Promise<MicReport> {
    let holders: MicHolder[] | null = null
    if (this.json) {
      const output = await this.run('pactl', ['-f', 'json', 'list', 'source-outputs'])
      holders = output === null ? null : parsePactlJson(output)
      if (holders === null && output === null) this.json = false
    }
    if (holders === null) {
      const output = await this.run('pactl', ['list', 'source-outputs'])
      if (output !== null) holders = parsePactlText(output)
      else this.json = true // pactl itself is unavailable; try JSON again next time
    }
    if (holders === null) return { holders: null, micInUse: null }
    const pids = this.own.pids()
    const others = holders.filter((holder) => !isOwn(holder, this.own, pids, this.parentOf))
    return { holders: others, micInUse: others.length > 0 }
  }
}

const CONSENT_STORE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'

/**
 * Windows' own record of which programs are using the microphone. The record is left "in use"
 * when a program crashes or is killed while recording, so a desktop program that is no longer
 * running is not counted.
 */
export class ConsentStoreMicMonitor implements MicMonitor {
  constructor(
    private readonly run: RunTool,
    private readonly own: OwnProcess,
    /** Lower-case names (without `.exe`) of the programs running now, or `null` if unknown. */
    private readonly running: () => Promise<Set<string> | null> = async () => null,
  ) {}

  async holders(): Promise<MicReport> {
    const output = await this.run('reg', ['query', CONSENT_STORE, '/s'])
    if (output === null) return { holders: null, micInUse: null }
    const pids = this.own.pids()
    let holders = parseConsentStore(output).filter((holder) => !isOwn(holder, this.own, pids))
    // Store apps are named by package, not program; only desktop programs (by path) can be checked.
    const exeName = (holder: MicHolder): string | null =>
      holder.path?.includes('#') ? (holder.name ?? '').toLowerCase().replace(/\.exe$/, '') || null : null
    if (holders.some((holder) => exeName(holder) !== null)) {
      const running = await this.running()
      if (running) holders = holders.filter((holder) => {
        const name = exeName(holder)
        return name === null || running.has(name)
      })
    }
    return { holders, micInUse: holders.length > 0 }
  }
}

/** Linux: window titles through `wmctrl`, or `xdotool` where there is no window manager support. */
export class X11WindowLister implements WindowLister {
  constructor(
    private readonly run: RunTool,
    private readonly processName: (pid: number) => Promise<string | null> = linuxProcessName,
  ) {}

  async windows(): Promise<WindowInfo[]> {
    const listed = await this.run('wmctrl', ['-lp'])
    if (listed !== null) {
      const windows = parseWmctrl(listed)
      return Promise.all(
        windows.map(async (window) => ({ ...window, name: window.pid ? await this.processName(window.pid) : null })),
      )
    }
    const names = await this.run('xdotool', ['search', '--onlyvisible', '--name', '.', 'getwindowname', '%@'])
    return names === null ? [] : parseXdotoolNames(names)
  }
}

async function linuxProcessName(pid: number): Promise<string | null> {
  try {
    return (await readFile(`/proc/${pid}/comm`, 'utf8')).trim() || null
  } catch {
    return null
  }
}

const WINDOWS_TITLES_SCRIPT =
  "Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { '{0}`t{1}`t{2}' -f $_.Id, $_.ProcessName, $_.MainWindowTitle }"
const WINDOWS_PROCESSES_SCRIPT = 'Get-Process | ForEach-Object { $_.ProcessName }'

/** The bits of a child process `PowerShellSession` uses; a stand-in in tests. */
export interface ShellChild {
  stdin: { write(text: string): unknown } | null
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  on(event: 'exit', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  kill(signal?: NodeJS.Signals): unknown
}

/** How long a request is waited for. A shell still starting keeps working on it after that. */
export const SHELL_WAIT_MS = TOOL_TIMEOUT_MS
/** A shell that has answered before and takes longer than this over one request has hung. */
export const SHELL_ANSWER_LIMIT_MS = 6000
/** A new shell gets this long for its first answer: PowerShell can take seconds to start cold. */
export const SHELL_STARTUP_LIMIT_MS = 20_000
/** After a shell fails, the next one is started no sooner than this, doubling each time. */
export const SHELL_BACKOFF_MS = 30_000
export const SHELL_MAX_BACKOFF_MS = 10 * 60_000

interface ShellRequest {
  marker: string
  sentAt: number
  limit: number
  /** Hands the answer to whoever is still waiting; a no-op once they have given up. */
  answer: (output: string | null) => void
}

/**
 * One PowerShell kept running and fed commands on standard input, instead of a new one every
 * few seconds: PowerShell is slow to start, often slower than the time a look is allowed. One
 * request at a time; a request made while another is under way gets `null` ("busy") at once. A
 * shell that hangs is killed, and the next one waits out a growing pause.
 */
export class PowerShellSession {
  private child: ShellChild | null = null
  private answered = false
  private buffer = ''
  private current: ShellRequest | null = null
  private nextId = 1
  private retryAt = 0
  private backoffMs = SHELL_BACKOFF_MS

  constructor(
    private readonly spawnShell: () => ShellChild = () =>
      spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }),
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** What the one-line `script` printed, or `null` if the shell is busy, failing or too slow. */
  run(script: string): Promise<string | null> {
    const now = this.now()
    const current = this.current
    if (current) {
      if (now - current.sentAt >= current.limit) this.fail()
      return Promise.resolve(null)
    }
    if (now < this.retryAt) return Promise.resolve(null)
    const child = this.child ?? this.start()
    if (!child?.stdin) return Promise.resolve(null)
    const marker = `<<vocalis-${this.nextId++}>>`
    return new Promise((resolve) => {
      let waiting = true
      const wait = setTimeout(() => finish(null), SHELL_WAIT_MS)
      const finish = (output: string | null): void => {
        if (!waiting) return
        waiting = false
        clearTimeout(wait)
        resolve(output)
      }
      const request: ShellRequest = { marker, sentAt: now, limit: this.answered ? SHELL_ANSWER_LIMIT_MS : SHELL_STARTUP_LIMIT_MS, answer: finish }
      this.current = request
      // The hard limit is checked here as well as on the next request, so a hung shell is not left running.
      setTimeout(() => {
        if (this.current === request) this.fail()
      }, request.limit).unref?.()
      try {
        // The marker goes down the same output stream as the answer, so it cannot overtake it.
        child.stdin!.write(`${script}; '${marker}'\n`)
      } catch {
        this.fail()
      }
    })
  }

  /** Stops the shell. */
  close(): void {
    const child = this.child
    this.child = null
    this.finishCurrent(null)
    child?.kill('SIGKILL')
  }

  private start(): ShellChild | null {
    let child: ShellChild
    try {
      child = this.spawnShell()
    } catch {
      this.backOff()
      return null
    }
    this.child = child
    this.answered = false
    this.buffer = ''
    child.on('error', () => {
      if (this.child === child) this.fail()
    })
    child.on('exit', () => {
      if (this.child !== child) return
      this.child = null
      this.finishCurrent(null)
      this.backOff()
    })
    child.stdout?.on('data', (chunk) => {
      if (this.child === child) this.read(String(chunk))
    })
    try {
      child.stdin?.write("[Console]::OutputEncoding = [Text.Encoding]::UTF8; $ProgressPreference = 'SilentlyContinue'\n")
    } catch {
      // Found out on the first request.
    }
    return child
  }

  private read(text: string): void {
    this.buffer += text
    const current = this.current
    if (!current) {
      // Nothing is waiting: keep only a tail, in case a marker is split across chunks.
      this.buffer = this.buffer.slice(-200)
      return
    }
    const at = this.buffer.indexOf(current.marker)
    if (at < 0) {
      if (this.buffer.length > 8 * 1024 * 1024) this.fail()
      return
    }
    const output = this.buffer.slice(0, at)
    this.buffer = this.buffer.slice(at + current.marker.length).replace(/^\r?\n/, '')
    this.answered = true
    this.backoffMs = SHELL_BACKOFF_MS
    this.finishCurrent(output)
  }

  private finishCurrent(output: string | null): void {
    const current = this.current
    this.current = null
    current?.answer(output)
  }

  /** The shell hung or broke: kill it, and start another only after a pause. */
  private fail(): void {
    const child = this.child
    this.child = null
    this.finishCurrent(null)
    child?.kill('SIGKILL')
    this.backOff()
  }

  private backOff(): void {
    this.retryAt = this.now() + this.backoffMs
    this.backoffMs = Math.min(this.backoffMs * 2, SHELL_MAX_BACKOFF_MS)
  }
}

/** Windows: each program's main window title, and the programs running, through one PowerShell. */
export class PowerShellWindowLister implements WindowLister {
  constructor(private readonly shell: PowerShellSession) {}

  async windows(): Promise<WindowInfo[]> {
    const output = await this.shell.run(WINDOWS_TITLES_SCRIPT)
    return output === null ? [] : parseWindowsTitles(output)
  }

  async running(): Promise<Set<string> | null> {
    const output = await this.shell.run(WINDOWS_PROCESSES_SCRIPT)
    if (output === null) return null
    return new Set(output.split(/\r?\n/).map((line) => line.trim().toLowerCase()).filter(Boolean))
  }
}

/** The macOS helper's answers, as `MacHelper` provides them. */
export interface MacCallSource {
  micHolders(): Promise<MicReport | null>
  callWindows(bundleIds: string[]): Promise<WindowInfo[] | null>
}

/** A window list this recent stands in when the helper is busy or slow to answer. */
const WINDOWS_REUSE_MS = 10_000

/** macOS: Core Audio's per-process input state, and window titles and addresses, from the helper. */
export class HelperMicMonitor implements MicMonitor, WindowLister {
  private lastWindows: { at: number; windows: WindowInfo[] } | null = null

  constructor(
    private readonly helper: () => MacCallSource | null,
    private readonly own: OwnProcess,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async holders(): Promise<MicReport> {
    const report = await this.helper()?.micHolders()
    if (!report) return { holders: null, micInUse: null }
    if (report.holders === null) return report
    const pids = this.own.pids()
    const holders = report.holders.filter((holder) => !isOwn(holder, this.own, pids))
    // The helper's "in use" counts the app's own recording; the holders without it settle it.
    return { ...report, holders, micInUse: holders.length > 0 }
  }

  async windows(): Promise<WindowInfo[]> {
    const bundleIds = CALL_APPS.flatMap((app) => app.mac)
    const windows = await this.helper()?.callWindows(bundleIds)
    const now = this.now()
    if (windows) {
      this.lastWindows = { at: now, windows }
      return windows
    }
    // Busy with the last request, or too slow: what it said a moment ago is closer than nothing.
    return this.lastWindows && now - this.lastWindows.at < WINDOWS_REUSE_MS ? this.lastWindows.windows : []
  }
}

/** Puts one look at the system together: who holds the microphone, then window titles if they could matter. */
export class CallProbe {
  constructor(
    private readonly platform: Platform,
    private readonly mic: MicMonitor,
    private readonly lister: WindowLister,
    private readonly own: OwnProcess,
  ) {}

  /** `callsKnown`: a call is being followed, so its windows are worth reading even while unsure. */
  async observe(context: { callsKnown?: boolean } = {}): Promise<CallObservation> {
    const report = await this.mic.holders()
    const holders = report.holders
    // Where the system cannot say who records, the app's own recording makes "in use" meaningless.
    const ownRecording = holders === null && this.own.recording?.() === true
    const micInUse = holders !== null ? holders.length > 0 : ownRecording ? null : (report.micInUse ?? null)
    const apps = (holders ?? []).map((holder) => identifyCallApp(holder, this.platform))
    // Titles are read only when they can matter, and only while a known call app or browser has
    // the microphone: a browser (for its call page), or on macOS a call app (for its "call ended"
    // screen; the helper reads only call apps' and browsers' windows). Where the holders are
    // unknown, only macOS reads them, and only while the microphone is busy or a call is followed.
    const browserOnMic = apps.some((app) => app?.browser)
    const callAppOnMic = apps.some((app) => app && !app.browser)
    const needTitles =
      holders !== null
        ? browserOnMic || (this.platform === 'darwin' && callAppOnMic)
        : this.platform === 'darwin' && (micInUse === true || (ownRecording && context.callsKnown === true))
    let windows = needTitles ? await this.lister.windows() : []
    const pids = this.own.pids()
    windows = windows.filter((window) => !(window.pid && pids.has(window.pid)))
    return { holders, micInUse, frontmost: report.frontmost ?? null, windows, ...(ownRecording ? { ownRecording } : {}) }
  }
}

/** Runtimes other apps run under too (Signal or Element on Linux): never a name for this app. */
const SHARED_RUNTIMES = new Set(['electron', 'electron.exe'])

/** The names this app may run under, for recognising its own recording when there is no process id. */
export function ownNames(appName: string, executable: string): string[] {
  const exe = basename(executable).toLowerCase()
  return [...new Set([appName.toLowerCase(), exe, exe.replace(/\.exe$/, '')])].filter((name) => !SHARED_RUNTIMES.has(name))
}

/** The right way to read this system. */
export function createCallProbe(
  platform: Platform,
  own: OwnProcess,
  helper: () => MacCallSource | null,
  run: RunTool = toolRunner(),
): CallProbe {
  if (platform === 'darwin') {
    const monitor = new HelperMicMonitor(helper, own)
    return new CallProbe(platform, monitor, monitor, own)
  }
  if (platform === 'win32') {
    const lister = new PowerShellWindowLister(new PowerShellSession())
    return new CallProbe(platform, new ConsentStoreMicMonitor(run, own, () => lister.running()), lister, own)
  }
  return new CallProbe(platform, new PactlMicMonitor(run, own), new X11WindowLister(run), own)
}
