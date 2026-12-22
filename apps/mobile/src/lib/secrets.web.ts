import type { SecretId } from '@undertone/core/types'
import type { Keys } from './providers'

// The web preview never persists keys: browsers have no equivalent of the Keychain.
const memory: Keys = { transcription: null, cleanup: null }

export async function loadKeys(): Promise<Keys> {
  return { ...memory }
}

export async function saveKey(id: SecretId, value: string | null): Promise<void> {
  memory[id] = value?.trim() || null
}
