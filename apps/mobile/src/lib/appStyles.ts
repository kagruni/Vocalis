import { categorizeApp } from '@undertone/core/appCategories'
import type { AppCategory, StyleId } from '@undertone/core/types'
import type { AppStyleOverride, MobileSettings } from './settings'

/** The category for an app: the user's choice for it, else the automatic one from its package and name. */
export function categoryForApp(packageName: string | null, label: string | null, overrides: AppStyleOverride[]): AppCategory {
  const chosen = packageName ? overrides.find((override) => override.packageName === packageName) : undefined
  return chosen?.category ?? categorizeApp(label, packageName)
}

/** The overrides list with [packageName] set to [category], or removed when it matches the automatic one. */
export function setAppCategory(overrides: AppStyleOverride[], packageName: string, label: string, category: AppCategory): AppStyleOverride[] {
  const rest = overrides.filter((override) => override.packageName !== packageName)
  if (categorizeApp(label, packageName) === category) return rest
  return [...rest, { packageName, label, category }].sort((a, b) => a.label.localeCompare(b.label))
}

const STYLES: readonly StyleId[] = ['formal', 'casual', 'veryCasual']

export function isStyleId(value: unknown): value is StyleId {
  return typeof value === 'string' && (STYLES as readonly string[]).includes(value)
}

/** The styles to clean up with: the settings' styles, with every category set to [override] when one was picked. */
export function stylesWithOverride(settings: MobileSettings, override: StyleId | null): Record<AppCategory, StyleId> {
  if (!override) return settings.styles
  return { personal: override, work: override, email: override, other: override }
}

/** Apps dictated into recently (from History, newest first), plus any with a chosen style. */
export function knownApps(history: { app: string | null; bundleId: string | null }[], overrides: AppStyleOverride[]): { packageName: string; label: string }[] {
  const seen = new Map<string, string>()
  for (const entry of history) {
    if (entry.bundleId && !seen.has(entry.bundleId)) seen.set(entry.bundleId, entry.app ?? entry.bundleId)
  }
  for (const override of overrides) if (!seen.has(override.packageName)) seen.set(override.packageName, override.label)
  return [...seen].map(([packageName, label]) => ({ packageName, label }))
}
