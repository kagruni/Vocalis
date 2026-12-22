import type { CleanupSecretId, StoredSecretId, TranscriptionSecretId } from '@undertone/core/types'
import { readJson, writeFileAtomic } from './settingsStore'

/** The OS keychain-backed cipher (Electron's `safeStorage`), abstracted so it can be faked in tests. */
export interface SecretCipher {
  isAvailable(): boolean
  encrypt(plain: string): Buffer
  decrypt(encrypted: Buffer): string
}

type StoredSecret = { enc: string } | { plain: string }

/** API keys and tokens: visible ASCII, no spaces (values are trimmed when saved). */
const PRINTABLE_KEY = /^[\x21-\x7e]+$/

/**
 * API keys on disk. Values are encrypted with the OS keychain when one is available and
 * otherwise stored as-is in a file only the user can read.
 */
export class SecretStore {
  private secrets: Partial<Record<StoredSecretId, StoredSecret>>

  constructor(
    private readonly path: string,
    private readonly cipher: SecretCipher,
  ) {
    const saved = readJson(path)
    this.secrets = typeof saved === 'object' && saved !== null ? (saved as typeof this.secrets) : {}
  }

  get encrypted(): boolean {
    return this.cipher.isAvailable()
  }

  get(id: StoredSecretId): string | null {
    const stored = this.secrets[id]
    if (!stored) return null
    if ('plain' in stored) return stored.plain || null
    try {
      const value = this.cipher.decrypt(Buffer.from(stored.enc, 'base64'))
      // A wrong key can occasionally "decrypt" to bytes rather than fail; keys are printable ASCII.
      return value && PRINTABLE_KEY.test(value) ? value : null
    } catch {
      // The keychain entry changed (new machine, new signing identity, or the app was renamed and
      // its keychain entry with it); the key must be re-entered.
      return null
    }
  }

  set(id: StoredSecretId, value: string | null): void {
    const trimmed = value?.trim()
    if (!trimmed) {
      delete this.secrets[id]
    } else if (this.cipher.isAvailable()) {
      this.secrets[id] = { enc: this.cipher.encrypt(trimmed).toString('base64') }
    } else {
      this.secrets[id] = { plain: trimmed }
    }
    this.save()
  }

  /**
   * Moves the single speech-to-text key of older versions to the provider it was used with. The
   * stored entry moves as it is, so this works without the keychain. A key already saved for
   * that provider wins, and the old one is dropped either way.
   */
  migrateTranscriptionKey(to: TranscriptionSecretId): void {
    const legacy = this.secrets.transcription
    if (!legacy) return
    if (!this.secrets[to]) this.secrets[to] = legacy
    delete this.secrets.transcription
    this.save()
  }

  /** Moves the legacy desktop cleanup key to the provider-specific id used by current versions. */
  migrateCleanupKey(to: CleanupSecretId): void {
    const legacy = this.secrets.cleanup
    if (!legacy) return
    if (!this.secrets[to]) this.secrets[to] = legacy
    delete this.secrets.cleanup
    this.save()
  }

  private save(): void {
    writeFileAtomic(this.path, JSON.stringify(this.secrets, null, 2))
  }
}
