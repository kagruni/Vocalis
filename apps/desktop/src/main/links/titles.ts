import { lookup as systemLookup, type LookupAddress } from 'node:dns'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { LookupFunction } from 'node:net'
import {
  buildLinkLabelPrompt,
  checkCopiedLink,
  extractPageTitle,
  isFetchableHost,
  isPublicAddress,
  looksLikeOneTimeLink,
  parseLinkLabel,
  parseWebUrl,
} from '@undertone/core/links'
import type { LanguageModel } from '@undertone/core/providers'
import type { LinkStore } from './store'

export const TITLE_TIMEOUT_MS = 5000
/** Titles live in the page's head; nothing past this is read. */
export const TITLE_MAX_BYTES = 64 * 1024
const MAX_REDIRECTS = 5
/** Generic, so the request says nothing about who is asking. */
const USER_AGENT = 'Mozilla/5.0 (compatible; link-title-fetcher)'

/** A link's host name resolved to an address on this computer or its network. */
export class BlockedAddressError extends Error {
  constructor(host: string, address: string) {
    super(`${host} resolves to ${address}, which is not a public address`)
    this.name = 'BlockedAddressError'
  }
}

/** Resolves a host name to every address it has. */
export type Resolver = (hostname: string) => Promise<LookupAddress[]>

const resolveWithSystem: Resolver = (hostname) =>
  new Promise((resolve, reject) => {
    systemLookup(hostname, { all: true, verbatim: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)))
  })

export interface FetchTitleOptions {
  timeoutMs?: number
  maxBytes?: number
  /** The system resolver by default. Tests point names at a local stand-in. */
  resolve?: Resolver
  /** Which resolved addresses may be connected to: public ones only, by default. */
  allowAddress?: (address: string, hostname: string) => boolean
}

/**
 * A `lookup` for the socket that resolves the name once, refuses it unless every address is
 * allowed, and hands the socket exactly those addresses. The connection goes to an address that
 * was checked, so a name cannot be re-pointed at a private address between check and connect.
 */
export function guardedLookup(resolve: Resolver, allowAddress: (address: string, hostname: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    const done = callback as (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void
    resolve(hostname).then(
      (found) => {
        const refused = found.find((entry) => !allowAddress(entry.address, hostname))
        if (refused) return done(new BlockedAddressError(hostname, refused.address), '', 0)
        const family = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : options.family
        const usable = family === 4 || family === 6 ? found.filter((entry) => entry.family === family) : found
        const first = usable[0]
        if (!first) {
          const error: NodeJS.ErrnoException = new Error(`no address for ${hostname}`)
          error.code = 'ENOTFOUND'
          return done(error, '', 0)
        }
        if (options.all) done(null, usable)
        else done(null, first.address, first.family)
      },
      (error: NodeJS.ErrnoException) => done(error, '', 0),
    )
  }
}

/** One GET, through a fresh connection whose address passed `lookup`. */
function get(url: URL, lookup: LookupFunction, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const request = send(
      url,
      {
        method: 'GET',
        // A fresh socket each time: a pooled one would skip the address check.
        agent: false,
        lookup,
        signal,
        headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1', 'user-agent': USER_AGENT },
      },
      resolve,
    )
    request.on('error', reject)
    request.end()
  })
}

/** The host to connect to, as `new URL` reads it (brackets dropped from IPv6). */
function connectHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '')
}

/**
 * Reads a page's title: og:title, twitter:title or `<title>`, from at most the first 64 KB,
 * within five seconds. Only public sites are contacted: every hop must be a public address or a
 * dotted name, and names must resolve to public addresses only (checked as the socket connects).
 * Redirects are followed by hand so that each hop also passes the privacy and one-time-link
 * checks. Returns null when there is no usable title or a redirect leads somewhere refused;
 * throws {@link BlockedAddressError} when the link's own host resolves to a private address.
 */
export async function fetchPageTitle(url: string, options: FetchTitleOptions = {}): Promise<string | null> {
  const maxBytes = options.maxBytes ?? TITLE_MAX_BYTES
  const lookup = guardedLookup(options.resolve ?? resolveWithSystem, options.allowAddress ?? ((address) => isPublicAddress(address)))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('timed out')), options.timeoutMs ?? TITLE_TIMEOUT_MS)
  try {
    let target = url
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const parsed = new URL(target)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
      // Address literals must be public; names must look public (no `intranet`, `*.local`…).
      if (!isFetchableHost(connectHost(parsed))) return null
      let response: IncomingMessage
      try {
        response = await get(parsed, lookup, controller.signal)
      } catch (error) {
        // A redirect into the local network is simply a dead end.
        if (hop > 0 && error instanceof BlockedAddressError) return null
        throw error
      }
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400) {
        const location = response.headers.location
        response.destroy()
        if (!location) return null
        const next = checkCopiedLink(new URL(location, target).href)
        if (!next.ok || looksLikeOneTimeLink(next.url)) return null
        target = next.url
        continue
      }
      if (status < 200 || status >= 300) {
        response.destroy()
        return null
      }
      const type = response.headers['content-type'] ?? ''
      if (type && !/text\/html|application\/xhtml\+xml/i.test(type)) {
        response.destroy()
        return null
      }
      const bytes = await readAtMost(response, maxBytes)
      return extractPageTitle(decode(bytes, type))
    }
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function readAtMost(response: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      chunks.push(chunk)
      size += chunk.byteLength
      if (size >= maxBytes) break
    }
  } finally {
    response.destroy()
  }
  return new Uint8Array(Buffer.concat(chunks).subarray(0, maxBytes))
}

/** Decodes with the charset from the header or the page's own `<meta charset>`, else UTF-8. */
function decode(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048))
  const charset =
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8'
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

/**
 * Whether a link may be sent to the cleanup model. One-time links (sign-in, reset, unsubscribe,
 * links carrying tokens) are never sent: the link itself is the secret. Nor are links to address
 * literals, single-label names or local-only names: they name machines on a private network,
 * and a model can say nothing useful about them anyway. Sending only the host instead was
 * considered, but the host is exactly what reveals a private network's layout.
 */
export function mayLabel(url: string): boolean {
  const host = parseWebUrl(url)?.host
  return host !== undefined && isFetchableHost(host) && !looksLikeOneTimeLink(url)
}

/** Asks the cleanup model for a "Site · Title" label. Null when there is no model or no answer. */
export async function labelWithModel(model: LanguageModel | null, url: string, pageTitle: string | null): Promise<string | null> {
  if (!model || !mayLabel(url)) return null
  const reply = await model.complete(buildLinkLabelPrompt({ url, pageTitle }), { effort: 'low', timeoutMs: 20_000 })
  return parseLinkLabel(reply)
}

export interface TitleLookupDeps {
  store: Pick<LinkStore, 'get' | 'setTitle' | 'setLookupStatus' | 'pending'>
  settings(): { enabled?: boolean; lookupTitles: boolean; modelLabels: boolean }
  fetchTitle(url: string): Promise<string | null>
  label(url: string, pageTitle: string | null): Promise<string | null>
  onChanged(url: string): void
}

/** Titles are looked up one at a time, one every two seconds, fifty queued at a time. */
export const TITLE_INTERVAL_MS = 2000
export const TITLE_BATCH = 50

/**
 * Finds titles for copied links that arrived without one: the page's own title if lookups are
 * on, else a model label if that is on. New links go to the front of the queue; links left
 * pending (say, by a restart) are backfilled in batches.
 */
export class TitleLookups {
  private readonly queue: string[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private busy = false

  constructor(private readonly deps: TitleLookupDeps) {}

  get running(): boolean {
    return this.timer !== null
  }

  start(intervalMs = TITLE_INTERVAL_MS): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.pump(), intervalMs)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Puts a link at the front of the queue. */
  enqueue(url: string): void {
    const index = this.queue.indexOf(url)
    if (index !== -1) this.queue.splice(index, 1)
    this.queue.unshift(url)
  }

  /** Looks up the next link in the queue, refilling it from the store when empty. */
  async pump(): Promise<void> {
    if (this.busy || this.deps.settings().enabled === false) return
    if (this.queue.length === 0) this.queue.push(...this.deps.store.pending(TITLE_BATCH))
    const url = this.queue.shift()
    if (!url) return
    this.busy = true
    try {
      await this.lookup(url)
    } finally {
      this.busy = false
    }
  }

  /** Finds and saves a title for one link. */
  async lookup(url: string): Promise<void> {
    const { store } = this.deps
    const link = store.get(url)
    if (!link || link.lookupStatus !== 'pending') return
    const { enabled, lookupTitles, modelLabels } = this.deps.settings()
    // Switched off while queued: leave it pending for when it is switched back on.
    if (enabled === false) return
    let pageTitle: string | null = null
    let failed = false
    // One-time links and links into a private network are neither fetched nor sent to the model.
    let withheld = !mayLabel(url)

    if (lookupTitles && !withheld) {
      try {
        pageTitle = await this.deps.fetchTitle(url)
      } catch (error) {
        if (error instanceof BlockedAddressError) withheld = true
        else failed = true
      }
      if (pageTitle) {
        store.setTitle(url, pageTitle, 'page')
        this.deps.onChanged(url)
        return
      }
    }
    if (modelLabels && !withheld) {
      try {
        const label = await this.deps.label(url, pageTitle)
        if (label) {
          store.setTitle(url, label, 'model')
          this.deps.onChanged(url)
          return
        }
      } catch {
        failed = true
      }
    }
    // The link may have been deleted, or titled by a fresh copy, while this ran.
    if (store.get(url)?.lookupStatus !== 'pending') return
    store.setLookupStatus(url, failed ? 'failed' : 'skipped')
    this.deps.onChanged(url)
  }
}
