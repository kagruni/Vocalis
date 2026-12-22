// The copied-link history: which copied links are kept (the privacy filter), how titles are
// read from pages and copied HTML, how links are ranked in the picker, and housekeeping. The
// clipboard watching, fetching and storage are up to each app.
export type { CopiedLink, LinkLookupStatus, LinkTitleSource } from './types'
export {
  MAX_LINK_LENGTH,
  PASSWORD_MANAGER_DOMAINS,
  checkCopiedLink,
  domainOf,
  isLocalHost,
  isSecretParam,
  parseIPv4,
  type LinkCheck,
  type LinkRejection,
} from './filter'
export {
  MAX_CLIPBOARD_HTML,
  MAX_TITLE_LENGTH,
  anchorTextFor,
  decodeEntities,
  extractPageTitle,
  isUselessTitle,
  stripTags,
  tidyTitle,
} from './titles'
export { looksLikeJwt, looksLikeOneTimeLink, secretLinkKind } from './secrets'
export {
  classifyAddress,
  classifyIPv4,
  classifyIPv6,
  isFetchableHost,
  isPublicAddress,
  parseIPv6,
  type AddressKind,
} from './address'
export {
  FREQUENT_LIMIT,
  LINK_RETENTION_DAYS,
  LinkNudges,
  MAX_STORED_LINKS,
  RECENT_LIMIT,
  frequencyScore,
  frequentWindowMs,
  linkMatches,
  linksToRemove,
  pickerSections,
  searchLinks,
  type PickerSections,
} from './rank'
export { MAX_LABEL_LENGTH, buildLinkLabelPrompt, parseLinkLabel } from './label'
export { formatWebUrl, parseWebUrl, type WebUrl } from './url'
