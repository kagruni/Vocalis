import { isLocalHost } from './address'
import { fragmentParams, isFragmentCredential, secretLinkKind } from './secrets'
import { formatWebUrl, parseParams, parseWebUrl, type WebUrl } from './url'

export { isLocalHost, parseIPv4 } from './address'

/** Longer than this is a data blob or a tracking monster, not a link worth keeping. */
export const MAX_LINK_LENGTH = 2048

export type LinkRejection =
  /** Not a single absolute http(s) link. */
  | 'not-a-link'
  | 'too-long'
  /** localhost or a loopback address: a dev server, never useful later and often private. */
  | 'local'
  /** A user name or password in the link itself. */
  | 'credentials'
  /** A password manager's own site. */
  | 'password-manager'
  /** A query parameter that carries a secret (token, key, password…). */
  | 'secret-in-query'
  /** The link itself is a secret: a webhook address, a session id, a signed token. */
  | 'secret-link'
  /** A sign-in, OAuth callback, confirmation, reset or unsubscribe link carrying its code. */
  | 'one-time'

export type LinkCheck =
  | {
      ok: true
      /** The link as it will be stored: tidied, with secrets removed from the fragment. */
      url: string
      /** Host name without a leading `www.`. */
      domain: string
    }
  | { ok: false; reason: LinkRejection }

/** Sites whose links are about someone's vault. Subdomains count too. */
export const PASSWORD_MANAGER_DOMAINS = [
  '1password.com',
  '1password.ca',
  '1password.eu',
  '1password.io',
  'bitwarden.com',
  'bitwarden.eu',
  'lastpass.com',
  'dashlane.com',
  'keepersecurity.com',
  'keepersecurity.eu',
  'nordpass.com',
  'roboform.com',
  'enpass.io',
  'keeper.io',
  'proton.me/pass',
  'pass.proton.me',
  'zoho.com/vault',
  'vault.zoho.com',
  'passbolt.com',
  'keepass.info',
]

const SECRET_KEYS = new Set([
  'token',
  'key',
  'secret',
  'password',
  'passwd',
  'pwd',
  'pass',
  'api_key',
  'apikey',
  'api-key',
  'access_token',
  'refresh_token',
  'id_token',
  'client_secret',
  'private_key',
  'privatekey',
  'auth',
  'authorization',
  'session',
  'sessionid',
  'sid',
  'sig',
  'signature',
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'x-goog-signature',
  'x-goog-credential',
  'otp',
  'jwt',
  'resourcekey',
  'jsessionid',
  'phpsessid',
  'aspsessionid',
  'sessid',
  'code_verifier',
])

/** Whether a query or fragment parameter name says its value is a secret. */
export function isSecretParam(name: string): boolean {
  const key = name.trim().toLowerCase()
  if (SECRET_KEYS.has(key)) return true
  // auth_token, csrfToken, user-password, aws_secret, X-Api-Key…
  return /(token|secret|password|passwd|credential|signature)s?$/.test(key) || /(^|[_-])(api|access|private|secret)[_-]?key$/.test(key)
}

/**
 * Decides whether copied text is a link worth remembering, and tidies it. Pure, so every app
 * applies the same privacy rules.
 */
export function checkCopiedLink(text: string): LinkCheck {
  let candidate = text.trim()
  // Links pasted from Markdown or email often come wrapped in angle brackets.
  if (candidate.startsWith('<') && candidate.endsWith('>')) candidate = candidate.slice(1, -1).trim()
  if (candidate.length > MAX_LINK_LENGTH) return { ok: false, reason: 'too-long' }

  const url = parseWebUrl(candidate)
  if (!url) return { ok: false, reason: 'not-a-link' }
  if (url.userinfo !== null) return { ok: false, reason: 'credentials' }
  if (isLocalHost(url.host)) return { ok: false, reason: 'local' }
  if (isPasswordManager(url)) return { ok: false, reason: 'password-manager' }
  if (url.query !== null && parseParams(url.query).some((param) => isSecretParam(param.key))) {
    return { ok: false, reason: 'secret-in-query' }
  }
  const secret = secretLinkKind(url)
  if (secret !== null) return { ok: false, reason: secret }

  const tidied: WebUrl = { ...url, fragment: stripFragmentSecrets(url.fragment) }
  return { ok: true, url: formatWebUrl(tidied), domain: domainOf(url.host) }
}

/** The host as people say it: without a leading `www.`. */
export function domainOf(host: string): string {
  return host.replace(/^www\./, '')
}

/**
 * Removes secret parameters from a fragment, which is where sign-in flows put tokens
 * (`#access_token=…`). Single-page-app routes (`#/inbox?token=…`) are handled too.
 */
function stripFragmentSecrets(fragment: string | null): string | null {
  if (fragmentParams(fragment) === '' || fragment === null) return fragment
  const question = fragment.indexOf('?')
  const route = question === -1 ? '' : fragment.slice(0, question + 1)
  const all = parseParams(fragmentParams(fragment))
  const kept = all.filter((param) => !isSecretParam(param.key) && !isFragmentCredential(param))
  if (kept.length === all.length) return fragment
  const rest = kept.map((param) => param.raw).join('&')
  const rebuilt = route ? (rest ? `${route}${rest}` : route.slice(0, -1)) : rest
  return rebuilt ? rebuilt : null
}

function isPasswordManager(url: WebUrl): boolean {
  const host = url.host
  const hostAndPath = `${host}${url.path}`.toLowerCase()
  return PASSWORD_MANAGER_DOMAINS.some((entry) => {
    if (entry.includes('/')) {
      return hostAndPath === entry || hostAndPath.startsWith(`${entry}/`) || hostAndPath.startsWith(`www.${entry}`)
    }
    return host === entry || host.endsWith(`.${entry}`)
  })
}
