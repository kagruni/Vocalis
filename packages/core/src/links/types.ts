/** Where a link's title came from. */
export type LinkTitleSource = 'anchor' | 'page' | 'model'

/** Where the title lookup for a link stands. */
export type LinkLookupStatus = 'pending' | 'done' | 'failed' | 'skipped'

/** A web link the user copied, as kept in the copied-link history. */
export interface CopiedLink {
  /** The tidied link; also its identity. */
  url: string
  /** Host without a leading `www.`. */
  domain: string
  title: string | null
  titleSource: LinkTitleSource | null
  firstCopiedAt: number
  lastCopiedAt: number
  copyCount: number
  pinned: boolean
  lookupStatus: LinkLookupStatus | null
}
