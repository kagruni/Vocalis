import { fetch } from 'expo/fetch'
import type { Fetch } from '@undertone/core/providers'

/**
 * Expo's native `fetch`: it sends binary request bodies as they are and honours cancellation,
 * which the speech upload needs. The core's provider clients take it as their `fetch`.
 */
export const appFetch: Fetch | undefined = fetch as unknown as Fetch
