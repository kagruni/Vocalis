// A small parser for web links. The core cannot rely on the `URL` global: React Native's is
// incomplete, and the iOS keyboard's JavaScript context has none. This handles only what the
// copied-link history needs: absolute http(s) links, split into their parts.

export interface WebUrl {
  scheme: 'http' | 'https'
  /** Whatever came before `@` in the authority, if anything. */
  userinfo: string | null
  /** Lower-cased. IPv6 addresses keep their brackets. */
  host: string
  /** `null` when absent or the scheme's default. */
  port: number | null
  /** Starts with `/`; `/` when the link has no path. */
  path: string
  /** Without the leading `?`; `null` when there is none. */
  query: string | null
  /** Without the leading `#`; `null` when there is none. */
  fragment: string | null
}

const DEFAULT_PORT = { http: 80, https: 443 } as const

/** Parses an absolute http(s) link. Returns null for anything else, including text with spaces. */
export function parseWebUrl(text: string): WebUrl | null {
  // Controls and whitespace never appear in a link someone copied on its own.
  if (!text || /[\s\u0000-\u001f\u007f]/.test(text)) return null
  const head = /^(https?):\/\//i.exec(text)
  if (!head?.[1]) return null
  const scheme = head[1].toLowerCase() as 'http' | 'https'
  let rest = text.slice(head[0].length)

  let fragment: string | null = null
  const hash = rest.indexOf('#')
  if (hash !== -1) {
    fragment = rest.slice(hash + 1)
    rest = rest.slice(0, hash)
  }
  let query: string | null = null
  const question = rest.indexOf('?')
  if (question !== -1) {
    query = rest.slice(question + 1)
    rest = rest.slice(0, question)
  }
  const slash = rest.indexOf('/')
  const authority = slash === -1 ? rest : rest.slice(0, slash)
  const path = slash === -1 ? '/' : rest.slice(slash)

  const at = authority.lastIndexOf('@')
  const userinfo = at === -1 ? null : authority.slice(0, at)
  const hostPort = at === -1 ? authority : authority.slice(at + 1)

  let host: string
  let portText: string | null = null
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']')
    if (close === -1) return null
    host = hostPort.slice(0, close + 1)
    const after = hostPort.slice(close + 1)
    if (after) {
      if (!after.startsWith(':')) return null
      portText = after.slice(1)
    }
  } else {
    const colon = hostPort.lastIndexOf(':')
    host = colon === -1 ? hostPort : hostPort.slice(0, colon)
    portText = colon === -1 ? null : hostPort.slice(colon + 1)
  }
  host = host.toLowerCase().replace(/\.$/, '')
  if (!isValidHost(host)) return null

  let port: number | null = null
  if (portText) {
    if (!/^\d{1,5}$/.test(portText)) return null
    port = Number(portText)
    if (port > 65535) return null
    if (port === DEFAULT_PORT[scheme]) port = null
  }
  return { scheme, userinfo, host, port, path, query, fragment }
}

function isValidHost(host: string): boolean {
  if (!host) return false
  if (host.startsWith('[')) return /^\[[0-9a-f:.]+\]$/.test(host)
  // Letters (any script), digits, hyphens and dots; no empty labels.
  return !/[/\\?#@%<>"'`{}|^\s]/.test(host) && host.split('.').every((label) => label.length > 0 && label.length <= 63)
}

/** Puts a parsed link back together. Equivalent links come out the same. */
export function formatWebUrl(url: WebUrl): string {
  const userinfo = url.userinfo === null ? '' : `${url.userinfo}@`
  const port = url.port === null ? '' : `:${url.port}`
  const query = url.query === null ? '' : `?${url.query}`
  const fragment = url.fragment === null ? '' : `#${url.fragment}`
  return `${url.scheme}://${userinfo}${url.host}${port}${url.path}${query}${fragment}`
}

/** Splits `a=1&b=2` into keys and values, percent-decoded where possible. */
export function parseParams(text: string): { key: string; value: string; raw: string }[] {
  if (!text) return []
  return text
    .split('&')
    .filter((part) => part.length > 0)
    .map((raw) => {
      const equals = raw.indexOf('=')
      const key = equals === -1 ? raw : raw.slice(0, equals)
      const value = equals === -1 ? '' : raw.slice(equals + 1)
      return { key: safeDecode(key), value: safeDecode(value), raw }
    })
}

export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '))
  } catch {
    return text
  }
}
