import * as SecureStore from 'expo-secure-store'
import type { SecretId } from '@undertone/core/types'
import type { Keys } from './providers'

/**
 * API keys live in the iOS Keychain and in Android's Keystore-backed secure storage, never in the
 * settings file. On iOS they land in the shared Keychain group (the first entry in the app's
 * `keychain-access-groups`, see plugins/withUndertoneShared.js), where the keyboard reads them:
 * service `undertone`, account `undertone.<id>`.
 */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: 'undertone',
  // Readable while the phone is locked after its first unlock, so a dictation that finishes
  // in the background can still reach the provider. Never migrated to another device.
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
}

const key = (id: SecretId): string => `undertone.${id}`

export async function loadKeys(): Promise<Keys> {
  const [transcription, cleanup] = await Promise.all([
    SecureStore.getItemAsync(key('transcription'), OPTIONS),
    SecureStore.getItemAsync(key('cleanup'), OPTIONS),
  ])
  return { transcription, cleanup }
}

export async function saveKey(id: SecretId, value: string | null): Promise<void> {
  const trimmed = value?.trim()
  if (trimmed) await SecureStore.setItemAsync(key(id), trimmed, OPTIONS)
  else await SecureStore.deleteItemAsync(key(id), OPTIONS)
}
