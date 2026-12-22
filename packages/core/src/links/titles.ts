
/** Titles are trimmed to this many characters. */
export const MAX_TITLE_LENGTH = 200

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  times: '×',
  divide: '÷',
  deg: '°',
  shy: '',
  zwj: '',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match
  })
}

/** Whitespace collapsed, entities decoded, length capped. */
export function tidyTitle(text: string): string {
  // Only the first 200 characters are kept, so a few KB of text is plenty to find them in.
  const clean = decodeEntities(stripTags(text).slice(0, 16 * 1024)).replace(/\s+/g, ' ').trim()
  return clean.length > MAX_TITLE_LENGTH ? `${clean.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…` : clean
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag)
  if (!match) return null
  return match[1] ?? match[2] ?? match[3] ?? ''
}

// HTML is scanned forward with indexOf rather than with regular expressions: a lazy or negated
// pattern such as `<meta\b[^>]*>` restarts at every `<meta` when the tag is never closed, which
// takes quadratic time on a page (or a clipboard) full of unclosed tags.

/** Replaces complete tags with a space; a `<` that is never closed stays as text. */
export function stripTags(text: string): string {
  let out = ''
  let from = 0
  for (;;) {
    const open = text.indexOf('<', from)
    if (open === -1) break
    const close = text.indexOf('>', open + 1)
    if (close === -1) break
    out += `${text.slice(from, open)} `
    from = close + 1
  }
  return out + text.slice(from)
}

function isNameChar(code: number): boolean {
  // 0-9, A-Z, a-z, _ (NaN past the end of the text is not).
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
}

/** Whether `name` (lower-case ASCII) appears at `at` in any case, followed by a non-name character. */
function nameAt(html: string, at: number, name: string): boolean {
  for (let index = 0; index < name.length; index++) {
    // Setting 0x20 lower-cases an ASCII letter; the names here are letters only.
    if ((html.charCodeAt(at + index) | 0x20) !== name.charCodeAt(index)) return false
  }
  return !isNameChar(html.charCodeAt(at + name.length))
}

/** Whether `<name` (any case, followed by a non-name character) starts at `at`. */
function tagStartsAt(html: string, at: number, name: string): boolean {
  return nameAt(html, at + 1, name)
}

/** The next `</name` (any case) at or after `from`, or -1. */
function closingTag(html: string, name: string, from: number): number {
  for (let at = html.indexOf('</', from); at !== -1; at = html.indexOf('</', at + 2)) {
    if (nameAt(html, at + 2, name)) return at
  }
  return -1
}

/**
 * The best title in a page's HTML: `og:title`, then `twitter:title`, then `<title>`.
 * Returns null when there is none, or only one that says nothing (a sign-in or error page).
 */
export function extractPageTitle(html: string): string | null {
  const metas = new Map<string, string>()
  let titleTag: string | null = null
  let svgCloses = true
  let at = html.indexOf('<')
  while (at !== -1) {
    if (tagStartsAt(html, at, 'meta')) {
      const end = html.indexOf('>', at)
      if (end === -1) break
      const tag = html.slice(at, end + 1)
      const key = (attribute(tag, 'property') ?? attribute(tag, 'name'))?.trim().toLowerCase()
      const content = attribute(tag, 'content')
      if (key && content !== null && !metas.has(key)) metas.set(key, content)
      at = html.indexOf('<', end + 1)
    } else if (svgCloses && tagStartsAt(html, at, 'svg')) {
      // <title> inside an inline <svg> is not the page's.
      const close = closingTag(html, 'svg', at + 4)
      if (close === -1) {
        svgCloses = false
        at = html.indexOf('<', at + 1)
      } else {
        at = html.indexOf('<', close + 1)
      }
    } else if (titleTag === null && tagStartsAt(html, at, 'title')) {
      const open = html.indexOf('>', at)
      if (open === -1) break
      const close = closingTag(html, 'title', open + 1)
      if (close === -1) break
      titleTag = html.slice(open + 1, close)
      at = html.indexOf('<', close + 1)
    } else {
      at = html.indexOf('<', at + 1)
    }
  }

  for (const candidate of [metas.get('og:title'), metas.get('twitter:title'), titleTag]) {
    if (candidate === undefined || candidate === null) continue
    const title = tidyTitle(candidate)
    if (title && !isUselessTitle(title)) return title
  }
  return null
}

const USELESS_TITLES = [
  /^(sign|log) ?(in|on|up)\b/i,
  /\b(sign|log) ?in (to|with)\b/i,
  /^(welcome|please wait|loading|redirecting|untitled|home|index|new tab|document)\.*$/i,
  /^just a moment/i,
  /^attention required/i,
  /^(access denied|forbidden|unauthori[sz]ed|not found|page not found|bad request|server error|service unavailable|gateway time-?out)\b/i,
  /^(error|oops)\b/i,
  /^(error|http)?\s*(40[0134]|50[0234])\b/i,
  /(^|[|:–—-]\s*)(40[0134]|50[0234])( error| not found| forbidden)?\s*$/i,
  /\bcaptcha\b/i,
  /^are you a robot/i,
  /enable javascript/i,
]

/** Sign-in pages, error pages and bot checks: titles that would label every link the same. */
export function isUselessTitle(title: string): boolean {
  const text = title.trim()
  return text.length < 2 || USELESS_TITLES.some((pattern) => pattern.test(text))
}

/** Link text that says nothing about where the link goes. */
const GENERIC_ANCHORS = new Set([
  'here',
  'click here',
  'link',
  'this link',
  'this',
  'read more',
  'more',
  'learn more',
  'see more',
  'source',
  'details',
  'open',
  'view',
  'go',
  'website',
  'url',
])

/** Clipboard HTML past this is not looked at: a link's own HTML is a few hundred bytes. */
export const MAX_CLIPBOARD_HTML = 64 * 1024

/**
 * The text of the link in copied HTML, when the copy came from a rendered page or document
 * (`<a href="…">Quarterly plan</a>`). Returns null when it is missing, generic or the address.
 */
export function anchorTextFor(html: string, url: string): string | null {
  if (!html) return null
  const source = html.length > MAX_CLIPBOARD_HTML ? html.slice(0, MAX_CLIPBOARD_HTML) : html
  const target = comparable(url)
  for (let at = source.indexOf('<'); at !== -1; ) {
    if (!tagStartsAt(source, at, 'a')) {
      at = source.indexOf('<', at + 1)
      continue
    }
    const open = source.indexOf('>', at)
    if (open === -1) return null
    const close = closingTag(source, 'a', open + 1)
    if (close === -1) return null
    const href = attribute(` ${source.slice(at + 2, open)}`, 'href')
    at = source.indexOf('<', close + 1)
    if (href === null || comparable(decodeEntities(href)) !== target) continue
    const text = tidyTitle(source.slice(open + 1, close))
    if (!text || GENERIC_ANCHORS.has(text.toLowerCase().replace(/[.!:…]+$/, ''))) return null
    if (looksLikeAddress(text, url)) return null
    return text
  }
  return null
}

function comparable(url: string): string {
  return url.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '').toLowerCase()
}

function looksLikeAddress(text: string, url: string): boolean {
  const plain = comparable(text)
  return plain === comparable(url) || /^(https?:\/\/|www\.)\S+$/i.test(text) || (/^\S+\.\S+$/.test(text) && comparable(url).startsWith(plain))
}
