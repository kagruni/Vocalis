import type { RecentRule } from '@shared/types'

/** How long a rule saved by voice can be undone from the pill, the Style page and the tray. */
export const RULE_UNDO_MS = 30_000

/**
 * Remembers the last rule saved by voice for {@link RULE_UNDO_MS}, so a misheard rule can be
 * taken back. Only the latest one is offered.
 */
export class RuleUndo {
  private recent: RecentRule | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly deps: {
      /** Removes the saved preference. */
      remove(preferenceId: string): void
      onChange(recent: RecentRule | null): void
      now?: () => number
    },
  ) {}

  current(): RecentRule | null {
    return this.recent
  }

  offer(preferenceId: string, message: string): RecentRule {
    const now = this.deps.now?.() ?? Date.now()
    this.clearTimer()
    this.recent = { preferenceId, message, expiresAt: now + RULE_UNDO_MS }
    this.timer = setTimeout(() => this.set(null), RULE_UNDO_MS)
    this.deps.onChange(this.recent)
    return this.recent
  }

  /** Takes the rule back. Returns whether there was one to undo. */
  undo(): boolean {
    const recent = this.recent
    if (!recent) return false
    this.deps.remove(recent.preferenceId)
    this.set(null)
    return true
  }

  dispose(): void {
    this.clearTimer()
  }

  private set(recent: RecentRule | null): void {
    this.clearTimer()
    this.recent = recent
    this.deps.onChange(recent)
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
