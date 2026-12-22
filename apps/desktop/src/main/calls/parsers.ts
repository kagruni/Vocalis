import type { MicHolder, WindowInfo } from '@undertone/core/calls'

// Readers for what the system tools print. Each returns `null` for output it cannot make
// sense of, so the caller can fall back to another tool or to "unknown".

/** `pactl -f json list source-outputs` (PulseAudio 16+ and PipeWire's pipewire-pulse). */
export function parsePactlJson(output: string): MicHolder[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const holders: MicHolder[] = []
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) continue
    const properties = (entry as { properties?: unknown }).properties
    if (typeof properties !== 'object' || properties === null) continue
    const holder = holderFromProperties(properties as Record<string, unknown>)
    if (holder) holders.push(holder)
  }
  return holders
}

/**
 * Plain `pactl list source-outputs`, for older versions without JSON. The headings are
 * translated ("Source Output #3", "Quellausgabe #3"), so blocks are split on unindented lines
 * and only the `key = "value"` properties, which are never translated, are read.
 */
export function parsePactlText(output: string): MicHolder[] {
  const holders: MicHolder[] = []
  let current: Record<string, string> | null = null
  const finish = (): void => {
    const holder = current ? holderFromProperties(current) : null
    if (holder) holders.push(holder)
  }
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue
    if (!/^\s/.test(line)) {
      finish()
      current = {}
      continue
    }
    const property = /^\s+([\w.-]+) = "(.*)"\s*$/.exec(line)
    if (property && current) current[property[1]!] = property[2]!.replace(/\\"/g, '"')
  }
  finish()
  return holders
}

function holderFromProperties(properties: Record<string, unknown>): MicHolder | null {
  const text = (key: string): string | null => {
    const value = properties[key]
    return typeof value === 'string' && value.trim() ? value.trim() : null
  }
  const binary = text('application.process.binary')
  const name = text('application.name')
  if (!binary && !name) return null
  const pid = Number(text('application.process.id'))
  return { name: binary ?? name, displayName: name, pid: Number.isInteger(pid) && pid > 0 ? pid : null }
}

/**
 * `reg query …\CapabilityAccessManager\ConsentStore\microphone /s`: Windows' record of which
 * programs used the microphone and when. A program is using it now when it has a start time and
 * its stop time is 0. Desktop programs sit under `NonPackaged`, named by their path with `#` for
 * `\`; Store apps are named by their package family.
 */
export function parseConsentStore(output: string): MicHolder[] {
  const holders: MicHolder[] = []
  let key: string | null = null
  let values: Record<string, string> = {}
  const finish = (): void => {
    if (!key) return
    const start = values.LastUsedTimeStart
    const stop = values.LastUsedTimeStop
    if (stop !== undefined && isZero(stop) && (start === undefined || !isZero(start))) {
      const name = key.replace(/^.*\\microphone\\(?:NonPackaged\\)?/i, '')
      if (name && !/\\/.test(name)) holders.push({ path: name, name: name.split('#').at(-1) ?? name, pid: null })
    }
  }
  for (const line of output.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) {
      finish()
      key = line.trim()
      values = {}
      continue
    }
    const value = /^\s+(\S+)\s+REG_\w+\s+(\S+)\s*$/.exec(line)
    if (value && key) values[value[1]!] = value[2]!
  }
  finish()
  return holders
}

function isZero(value: string): boolean {
  return /^(?:0x)?0+$/i.test(value)
}

/** `wmctrl -lp`: window id, desktop, pid, host, then the title. */
export function parseWmctrl(output: string): WindowInfo[] {
  const windows: WindowInfo[] = []
  for (const line of output.split(/\r?\n/)) {
    const match = /^0x[0-9a-f]+\s+-?\d+\s+(\d+)\s+\S+\s?(.*)$/i.exec(line)
    if (!match) continue
    const title = match[2]!.trim()
    const pid = Number(match[1])
    if (title) windows.push({ title, pid: pid > 0 ? pid : null })
  }
  return windows
}

/** `xdotool search --onlyvisible --name . getwindowname %@`: one title per line. */
export function parseXdotoolNames(output: string): WindowInfo[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((title) => ({ title }))
}

/** What the PowerShell window query prints: `pid<TAB>process<TAB>title` per line. */
export function parseWindowsTitles(output: string): WindowInfo[] {
  const windows: WindowInfo[] = []
  for (const line of output.split(/\r?\n/)) {
    const [pid, name, ...rest] = line.split('\t')
    const title = rest.join('\t').trim()
    if (!title || !name) continue
    windows.push({ title, name: `${name.trim()}.exe`, pid: Number(pid) || null })
  }
  return windows
}
