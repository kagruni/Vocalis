import { chatProviderInfo } from '@undertone/core/providers'
import type { Settings } from '@undertone/core/types'

/** The service the cleanup model runs at ("Anthropic", or the endpoint's host), or `''` when it can't be told. */
export function cleanupService(settings: Settings): string {
  if (settings.cleanup.provider === 'anthropic') return 'Anthropic'
  return hostOf(chatProviderInfo(settings.cleanup.provider)?.baseUrl ?? settings.cleanup.baseUrl)
}

/** Where text for the cleanup model is sent, for "sends … to X" notes. */
export function cleanupServiceName(settings: Settings): string {
  return cleanupService(settings) || 'the cleanup model'
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}
