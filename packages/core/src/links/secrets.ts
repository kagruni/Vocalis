// Links that are themselves a secret or a one-shot action: magic sign-in links, OAuth callbacks,
// webhook addresses, links carrying a session id or a signed token. Some are never fetched
// (fetching could use them up); the clearest ones are never even recorded.
import { parseParams, parseWebUrl, safeDecode, type WebUrl } from './url'

/**
 * Path segments that mark a link which signs someone in, confirms something or unsubscribes:
 * the word on its own (`/verify`), with an extension, or leading a compound (`/reset-password`).
 */
const ONE_TIME_SEGMENT =
  /^(login|logon|signin|sign-in|sign_in|magic|magiclink|magic-link|verify|verification|confirm|confirmation|activate|activation|unsubscribe|optout|opt-out|reset|reset-password|password-reset|invite|invitation|accept|approve|auth|oauth|oauth2|callback|sso|saml|otp|token|one-time|onetime|passwordless|validate|redeem|claim)([-_.].*)?$/i

/** Query keys whose values are typically single-use. */
const ONE_TIME_KEYS = /^(code|key|k|t|tk|hash|h|nonce|state|ticket|uid|e|email|u|id_token|login|magic|confirm|verify|reset|invite|unsub)$/i

/**
 * Query keys whose value is, nearly always, a one-shot credential: OAuth and Firebase codes,
 * nonces, CAS tickets, magic-link and reset codes. A link carrying one is not recorded. Short
 * generic keys (`t`, `u`, `e`, `h`) are left out: share links use them for harmless tracking.
 */
const CREDENTIAL_KEYS = new Set([
  'code',
  'oobcode',
  'nonce',
  'ticket',
  'id_token',
  'magic',
  'magic_link',
  'magiclink',
  'confirm',
  'confirmation',
  'confirmation_token',
  'verify',
  'verification',
  'reset',
  'unsub',
  'otc',
  'samlresponse',
  'samlrequest',
  'saml_response',
  'relaystate',
])

/** Path parameters (`;jsessionid=…`) that carry a session. */
const SESSION_PATH_PARAMS = /^(jsessionid|phpsessid|aspsessionid|sessionid|sessid|sid|cfid|cftoken)$/i

/** Services whose links are webhook addresses: anyone holding one can post as the owner. */
const WEBHOOK_HOSTS = ['hooks.slack.com', 'hooks.zapier.com', 'webhook.office.com', 'hook.integromat.com', 'hook.make.com', 'webhook.site']
const WEBHOOK_PATHS: { host: string; path: RegExp }[] = [
  { host: 'discord.com', path: /^\/api(\/v\d+)?\/webhooks\//i },
  { host: 'discordapp.com', path: /^\/api(\/v\d+)?\/webhooks\//i },
  { host: 'outlook.office.com', path: /^\/webhook(b2)?\//i },
  { host: 'outlook.office365.com', path: /^\/webhook(b2)?\//i },
  { host: 'maker.ifttt.com', path: /^\/trigger\//i },
  { host: 'api.telegram.org', path: /^\/(file\/)?bot\d+:/i },
]

function hostIs(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

/** A JSON Web Token: three base64url parts, the first two being JSON objects (`eyJ…`). */
export function looksLikeJwt(text: string): boolean {
  return /^eyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*$/.test(text)
}

/** A long run of random-looking letters and digits, like a token or a signed id. */
function isOpaqueToken(text: string, minLength: number): boolean {
  if (text.length < minLength || !/^[A-Za-z0-9_\-.~+/=%]+$/.test(text)) return false
  // Readable words, and hex ids (git hashes, Notion page ids) that carry nothing secret and do
  // not expire, are set aside; what is left has to be long and mix letters with digits.
  const rest = text
    .split(/[-_.~]/)
    .filter((word) => !/^[A-Za-z]+$/.test(word) && !/^[0-9a-f]{8,}$/i.test(word))
    .join('')
  return rest.length >= minLength && /[A-Za-z]/.test(rest) && /\d/.test(rest)
}

/** Path segments without their `;key=value` parameters, and those parameters. */
function pathParts(path: string): { segments: string[]; params: { key: string; value: string }[] } {
  const segments: string[] = []
  const params: { key: string; value: string }[] = []
  for (const raw of path.split('/')) {
    const [segment = '', ...rest] = raw.split(';')
    segments.push(safeDecode(segment))
    for (const param of rest) {
      const equals = param.indexOf('=')
      params.push({ key: equals === -1 ? param : param.slice(0, equals), value: equals === -1 ? '' : param.slice(equals + 1) })
    }
  }
  return { segments, params }
}

/**
 * Whether fetching a link could use it up: magic sign-in links, email confirmations,
 * unsubscribe and password-reset links. These are never fetched for a title, nor sent to a model.
 */
export function looksLikeOneTimeLink(url: string): boolean {
  const parsed = parseWebUrl(url)
  if (!parsed) return true
  if (secretLinkKind(parsed) !== null) return true
  for (const segment of parsed.path.split('/')) {
    if (ONE_TIME_SEGMENT.test(segment) || isOpaqueToken(segment, 40)) return true
  }
  for (const { key, value } of parseParams(parsed.query ?? '')) {
    if (ONE_TIME_KEYS.test(key) && value.length >= 6) return true
    if (isOpaqueToken(value, 20)) return true
  }
  return false
}

/**
 * Why a link must not be kept at all, or null when it may be:
 * - `secret-link`: a webhook address, a session id in the path, or a signed token (JWT) anywhere;
 * - `one-time`: an OAuth or SAML callback, or a sign-in, confirmation, reset or unsubscribe link
 *   that carries its code.
 *
 * Narrower than {@link looksLikeOneTimeLink} on purpose: long ids in a path or query (Google Docs,
 * Drive, playlists) make a link unsafe to fetch blindly, but they are the links people keep.
 */
export function secretLinkKind(url: WebUrl): 'secret-link' | 'one-time' | null {
  const { host } = url
  if (WEBHOOK_HOSTS.some((domain) => hostIs(host, domain))) return 'secret-link'
  if (WEBHOOK_PATHS.some((entry) => hostIs(host, entry.host) && entry.path.test(url.path))) return 'secret-link'

  const { segments, params: pathParams } = pathParts(url.path)
  if (pathParams.some((param) => SESSION_PATH_PARAMS.test(param.key) && param.value.length > 0)) return 'secret-link'
  if (segments.some(looksLikeJwt)) return 'secret-link'
  // `/webhooks/<id>/<token>` on any site.
  const hook = segments.findIndex((segment) => /^webhooks?$/i.test(segment))
  if (hook !== -1 && segments.slice(hook + 1).some((segment) => segment.length >= 16)) return 'secret-link'

  // Tokens in the fragment are cut off instead (see isFragmentCredential); in the query they stay.
  const query = parseParams(url.query ?? '')
  if (query.some((param) => looksLikeJwt(param.value))) return 'secret-link'

  const keys = new Set(query.map((param) => param.key.trim().toLowerCase()))
  // An OAuth callback: the code may be short, but together with `state` it is unmistakable.
  if (keys.has('code') && keys.has('state')) return 'one-time'
  if (query.some((param) => CREDENTIAL_KEYS.has(param.key.trim().toLowerCase()) && param.value.length >= 6)) return 'one-time'

  // A sign-in, reset or unsubscribe path that carries its payload in a later segment or the query.
  const marker = segments.findIndex((segment) => ONE_TIME_SEGMENT.test(segment))
  if (marker !== -1) {
    const later = segments.slice(marker + 1)
    if (later.some((segment) => segment.length >= 6 && /\d/.test(segment) && /[A-Za-z]/.test(segment))) return 'one-time'
    if (later.some((segment) => isOpaqueToken(segment, 20))) return 'one-time'
    if (query.some((param) => param.value.length >= 8 && isOpaqueToken(param.value, 8))) return 'one-time'
  }
  return null
}

/** The `key=value` part of a fragment, including a single-page-app route's query (`#/a?b=1`). */
export function fragmentParams(fragment: string | null): string {
  if (fragment === null || !fragment.includes('=')) return ''
  const question = fragment.indexOf('?')
  return question === -1 ? fragment : fragment.slice(question + 1)
}

/** Fragment parameters that are cut off a kept link: credentials an OAuth flow left there. */
export function isFragmentCredential(param: { key: string; value: string }): boolean {
  const key = param.key.trim().toLowerCase()
  return key === 'code' || key === 'oobcode' || key === 'nonce' || looksLikeJwt(param.value)
}
