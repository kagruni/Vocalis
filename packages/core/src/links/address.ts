// What kind of address a link's host is: loopback, private, link-local, public… Pure, so the
// recording filter and the page-title fetcher share one reading of every spelling of an address
// (`2130706433`, `0x7f.1`, `[::ffff:7f00:1]`, `[0::1]`…).

/**
 * Reads an IPv4 address the way browsers do, so that `2130706433`, `0x7f.1` and `0177.0.0.1`
 * are all recognised as 127.0.0.1. Returns null when the host is not an address.
 */
export function parseIPv4(host: string): number | null {
  const parts = host.split('.')
  if (parts.length > 4 || parts.some((part) => part === '')) return null
  const numbers: number[] = []
  for (const part of parts) {
    let value: number
    if (/^0x[0-9a-f]*$/i.test(part)) value = part.length === 2 ? 0 : parseInt(part.slice(2), 16)
    else if (/^0[0-7]+$/.test(part)) value = parseInt(part.slice(1), 8)
    else if (/^\d+$/.test(part)) value = Number(part)
    else return null
    numbers.push(value)
  }
  const last = numbers.pop() as number
  if (numbers.some((value) => value > 255)) return null
  if (last >= 256 ** (4 - numbers.length)) return null
  return numbers.reduce((sum, value, index) => sum + value * 256 ** (3 - index), 0) + last
}

/** Strict dotted-quad IPv4, as it appears at the end of an IPv6 address. */
function parseDottedQuad(text: string): number | null {
  const parts = text.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null
    value = value * 256 + Number(part)
  }
  return value
}

/**
 * Parses an IPv6 address (without brackets) into its eight 16-bit groups, handling `::`
 * anywhere, leading zeros, and a dotted IPv4 tail (`::ffff:127.0.0.1`). Zone ids are refused.
 */
export function parseIPv6(text: string): number[] | null {
  if (!text || text.length > 45 || !/^[0-9a-f:.]+$/i.test(text)) return null
  const halves = text.split('::')
  if (halves.length > 2) return null
  const groupsOf = (part: string): number[] | null => {
    if (part === '') return []
    const out: number[] = []
    const pieces = part.split(':')
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index] as string
      if (piece.includes('.')) {
        // Only the very last piece may be an IPv4 address.
        if (index !== pieces.length - 1) return null
        const v4 = parseDottedQuad(piece)
        if (v4 === null) return null
        out.push(Math.floor(v4 / 65536), v4 % 65536)
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null
        out.push(parseInt(piece, 16))
      }
    }
    return out
  }
  const head = groupsOf(halves[0] as string)
  if (!head) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  // A dotted tail is only allowed at the very end, so it cannot sit before `::`.
  if ((halves[0] as string).includes('.')) return null
  const tail = groupsOf(halves[1] as string)
  if (!tail) return null
  const missing = 8 - head.length - tail.length
  if (missing < 1) return null
  return [...head, ...new Array<number>(missing).fill(0), ...tail]
}

export type AddressKind =
  /** Reachable on the internet. */
  | 'public'
  /** 127/8, ::1, and IPv4 loopback written as IPv6. */
  | 'loopback'
  /** 0.0.0.0/8 and `::`. */
  | 'unspecified'
  /** RFC 1918, carrier-grade NAT, unique-local IPv6, old site-local IPv6. */
  | 'private'
  /** 169.254/16 (cloud metadata lives here) and fe80::/10. */
  | 'link-local'
  | 'multicast'
  | 'broadcast'
  /** Documentation, benchmarking, future use and other ranges that are never a real site. */
  | 'reserved'

function inV4(value: number, base: string, bits: number): boolean {
  const start = parseDottedQuad(base) as number
  const size = 2 ** (32 - bits)
  return value >= start && value < start + size
}

/** The kind of an IPv4 address given as a 32-bit number. */
export function classifyIPv4(value: number): AddressKind {
  if (value === 0xffffffff) return 'broadcast'
  if (inV4(value, '0.0.0.0', 8)) return 'unspecified'
  if (inV4(value, '127.0.0.0', 8)) return 'loopback'
  if (inV4(value, '10.0.0.0', 8) || inV4(value, '172.16.0.0', 12) || inV4(value, '192.168.0.0', 16)) return 'private'
  if (inV4(value, '100.64.0.0', 10)) return 'private'
  if (inV4(value, '169.254.0.0', 16)) return 'link-local'
  if (inV4(value, '224.0.0.0', 4)) return 'multicast'
  if (
    inV4(value, '192.0.0.0', 24) ||
    inV4(value, '192.0.2.0', 24) ||
    inV4(value, '198.18.0.0', 15) ||
    inV4(value, '198.51.100.0', 24) ||
    inV4(value, '203.0.113.0', 24) ||
    inV4(value, '240.0.0.0', 4)
  ) {
    return 'reserved'
  }
  return 'public'
}

/** The kind of an IPv6 address given as eight groups. IPv4 embedded in it is judged as IPv4. */
export function classifyIPv6(groups: number[]): AddressKind {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups
  const v4 = g6 * 65536 + g7
  const upperZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0
  if (upperZero && g5 === 0) {
    if (g6 === 0 && g7 === 0) return 'unspecified'
    if (g6 === 0 && g7 === 1) return 'loopback'
    // IPv4-compatible (deprecated, ::a.b.c.d): the system may still route it as IPv4.
    return classifyIPv4(v4)
  }
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-translated (::ffff:0:a.b.c.d).
  if (upperZero && g5 === 0xffff) return classifyIPv4(v4)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return classifyIPv4(v4)
  // NAT64 (64:ff9b::/96 and the local-use 64:ff9b:1::/48) reaches the embedded IPv4 address.
  if (g0 === 0x64 && g1 === 0xff9b) return g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 ? classifyIPv4(v4) : 'private'
  // 6to4 (2002::/16) carries an IPv4 address in its second and third groups.
  if (g0 === 0x2002) return classifyIPv4(g1 * 65536 + g2)
  if ((g0 & 0xff00) === 0xff00) return 'multicast'
  if ((g0 & 0xffc0) === 0xfe80) return 'link-local'
  // Site-local (fec0::/10, deprecated) and unique-local (fc00::/7).
  if ((g0 & 0xffc0) === 0xfec0 || (g0 & 0xfe00) === 0xfc00) return 'private'
  // Global unicast is 2000::/3; of that, IETF protocol space (Teredo, ORCHID…) and the
  // documentation prefix are not sites.
  if ((g0 & 0xe000) !== 0x2000) return 'reserved'
  if (g0 === 0x2001 && (g1 < 0x0200 || g1 === 0x0db8)) return 'reserved'
  if (g0 === 0x3fff && g1 < 0x1000) return 'reserved'
  return 'public'
}

/**
 * The kind of an address literal: dotted (or browser-style) IPv4, or IPv6 with or without
 * brackets. Null when the text is not an address.
 */
export function classifyAddress(text: string): AddressKind | null {
  const bare = text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1) : text
  if (bare.includes(':')) {
    const groups = parseIPv6(bare)
    return groups ? classifyIPv6(groups) : null
  }
  const v4 = parseIPv4(bare)
  return v4 === null ? null : classifyIPv4(v4)
}

/** Whether an address literal is one that a public web page can live at. */
export function isPublicAddress(text: string): boolean {
  return classifyAddress(text) === 'public'
}

/** Top-level names that only ever mean a machine on the local network. */
const LOCAL_SUFFIXES = ['localhost', 'local', 'localdomain', 'internal', 'intranet', 'corp', 'home', 'lan', 'home.arpa', 'arpa']

/**
 * Whether a link's host may be fetched from this computer: a public address, or a dotted name
 * outside the local-only top-level names. Names still have to resolve to public addresses when
 * connecting, which the app checks separately.
 */
export function isFetchableHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (!name) return false
  const kind = classifyAddress(name)
  if (kind !== null) return kind === 'public'
  // A single label (`intranet`, `nas`) is resolved through the local search domain.
  if (!name.includes('.')) return false
  return !LOCAL_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`.${suffix}`))
}

/** localhost, `*.localhost`, and loopback or unspecified addresses in any spelling. */
export function isLocalHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (name === 'localhost' || name.endsWith('.localhost')) return true
  const kind = classifyAddress(name)
  return kind === 'loopback' || kind === 'unspecified'
}
