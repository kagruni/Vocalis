import * as SecureStore from 'expo-secure-store'
import type { SecretId } from '@undertone/core/types'
import { UndertoneShared } from '../../modules/undertone-shared'
import { SharedKeychain } from './keyboard/contract'
import type { Keys } from './providers'

/**
 * API keys on iOS live in the shared Keychain group, under a service and account the keyboard
 * knows (`SharedKeychain` in keyboard/contract.ts and Kit/SharedContract.swift), so the keyboard
 * can read them. Readable after the first unlock, never migrated to another device, never in the
 * settings file. secrets.ts is the Android version.
 *
 * Phase 2 kept keys in expo-secure-store; they are moved over the first time they are read.
 */
const LEGACY: SecureStore.SecureStoreOptions = {
  keychainService: 'undertone',
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
}

const legacyKey = (id: SecretId): string => `undertone.${id}`
const account = (id: SecretId): string => SharedKeychain.accounts[id]

async function load(id: SecretId): Promise<string | null> {
  const shared = UndertoneShared
  if (!shared) return SecureStore.getItemAsync(legacyKey(id), LEGACY)
  const value = shared.getSecret(account(id))
  if (value) return value
  const legacy = await SecureStore.getItemAsync(legacyKey(id), LEGACY).catch(() => null)
  if (!legacy) return null
  shared.setSecret(account(id), legacy)
  await SecureStore.deleteItemAsync(legacyKey(id), LEGACY).catch(() => {})
  return legacy
}

export async function loadKeys(): Promise<Keys> {
  const [transcription, cleanup] = await Promise.all([load('transcription'), load('cleanup')])
  return { transcription, cleanup }
}

export async function saveKey(id: SecretId, value: string | null): Promise<void> {
  const trimmed = value?.trim() || null
  const shared = UndertoneShared
  if (!shared) {
    if (trimmed) await SecureStore.setItemAsync(legacyKey(id), trimmed, LEGACY)
    else await SecureStore.deleteItemAsync(legacyKey(id), LEGACY)
    return
  }
  shared.setSecret(account(id), trimmed)
  await SecureStore.deleteItemAsync(legacyKey(id), LEGACY).catch(() => {})
}
