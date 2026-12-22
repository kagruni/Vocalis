import Constants from 'expo-constants'
import { Directory, Paths } from 'expo-file-system'
import { Platform } from 'react-native'

/** The App Group identifier from app.config.ts (`extra.appGroup`). */
export function appGroupId(): string | null {
  const value = (Constants.expoConfig?.extra as { appGroup?: unknown } | undefined)?.appGroup
  return typeof value === 'string' ? value : null
}

/**
 * Where data the keyboard will also read lives: the App Group container on iOS, the app's own
 * documents folder on Android (the bubble and IME run in the app's own process there). `null`
 * means the platform default should be used.
 */
export function sharedDirectory(): Directory | null {
  if (Platform.OS === 'ios') {
    const group = appGroupId()
    const container = group ? Paths.appleSharedContainers[group] : undefined
    // Missing only in a build signed without the App Group entitlement (e.g. a simulator build
    // with no team). Fall back to the app's own documents rather than refusing to start.
    if (container) return container
  }
  return Paths.document
}
