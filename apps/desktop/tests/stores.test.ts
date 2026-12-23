import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultSettings } from '@undertone/core/defaults'
import { SecretStore, type SecretCipher } from '../src/main/store/secretStore'
import { SettingsStore } from '../src/main/store/settingsStore'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vocalis-store-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('SettingsStore', () => {
  it('starts from platform defaults', () => {
    const store = new SettingsStore(join(dir, 'settings.json'), 'darwin')
    expect(store.get()).toEqual(defaultSettings('darwin'))
    expect(new SettingsStore(join(dir, 'other.json'), 'win32').get().shortcuts.pushToTalk).toEqual([
      'ControlLeft',
      'MetaLeft',
    ])
  })

  it('persists updates, notifies listeners and reloads them', () => {
    const path = join(dir, 'nested', 'settings.json')
    const store = new SettingsStore(path, 'darwin')
    const seen: string[] = []
    const unsubscribe = store.onChange((settings) => seen.push(settings.language))

    store.update({ language: 'de', shortcuts: { pushToTalk: ['Fn'] } })
    unsubscribe()
    store.update({ language: 'fr' })

    expect(seen).toEqual(['de'])
    const reloaded = new SettingsStore(path, 'darwin').get()
    expect(reloaded.language).toBe('fr')
    expect(reloaded.shortcuts.pushToTalk).toEqual(['Fn'])
    expect(reloaded.shortcuts.cancel).toEqual(['Escape'])
  })

  it('migrates a hosted generic cleanup endpoint to its provider', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(
      path,
      JSON.stringify({
        cleanup: { provider: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-custom' },
      }),
    )
    expect(new SettingsStore(path, 'darwin').get().cleanup).toMatchObject({
      provider: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'llama-custom',
    })
  })

  it('starts the meetings switch where the single cleanup switch was left, then keeps the two apart', () => {
    const path = join(dir, 'settings.json')
    const switches = () => {
      const { enabled, meetings } = new SettingsStore(path, 'darwin').get().cleanup
      return { enabled, meetings }
    }
    writeFileSync(path, JSON.stringify({ cleanup: { enabled: false } }))
    expect(switches()).toEqual({ enabled: false, meetings: false })
    writeFileSync(path, JSON.stringify({ cleanup: { enabled: true } }))
    expect(switches()).toEqual({ enabled: true, meetings: true })

    new SettingsStore(path, 'darwin').update({ cleanup: { enabled: false } })
    expect(switches()).toEqual({ enabled: false, meetings: true })
  })

  it('moves a retired Groq cleanup default to a current model', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(path, JSON.stringify({ cleanup: { provider: 'groq', model: 'llama-3.1-8b-instant' } }))
    expect(new SettingsStore(path, 'darwin').get().cleanup).toMatchObject({
      provider: 'groq',
      model: 'openai/gpt-oss-20b',
    })
  })

  it('migrates the retired xAI API base URL', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(
      path,
      JSON.stringify({
        transcription: { provider: 'xai', baseUrl: 'https://api.x.ai/v1' },
        cleanup: { provider: 'xai', baseUrl: 'https://api.x.ai/v1' },
      }),
    )
    const settings = new SettingsStore(path, 'darwin').get()
    expect(settings.transcription.baseUrl).toBe('https://api.grok.com/v1')
    expect(settings.cleanup.baseUrl).toBe('https://api.grok.com/v1')
  })

  it('fills in settings added since the file was written, and survives a corrupt file', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(path, JSON.stringify({ language: 'es', audio: { sounds: false } }))
    const store = new SettingsStore(path, 'darwin')
    expect(store.get().language).toBe('es')
    expect(store.get().audio).toEqual({ deviceId: null, sounds: false, muteWhileDictating: true })
    expect(store.get().paste.restoreClipboard).toBe(true)

    writeFileSync(path, '{ not json')
    expect(new SettingsStore(path, 'darwin').get()).toEqual(defaultSettings('darwin'))
  })
})

describe('SecretStore', () => {
  const xor = (input: Buffer): Buffer => Buffer.from(input.map((byte) => byte ^ 0x5a))
  const cipher = (available: boolean): SecretCipher => ({
    isAvailable: () => available,
    encrypt: (plain) => xor(Buffer.from(plain, 'utf8')),
    decrypt: (encrypted) => xor(encrypted).toString('utf8'),
  })

  it('encrypts at rest when the keychain is available', () => {
    const path = join(dir, 'secrets.json')
    const store = new SecretStore(path, cipher(true))
    expect(store.encrypted).toBe(true)
    expect(store.get('transcription')).toBeNull()

    store.set('transcription', '  sk-secret-value  ')
    expect(store.get('transcription')).toBe('sk-secret-value')
    expect(readFileSync(path, 'utf8')).not.toContain('sk-secret-value')
    expect(new SecretStore(path, cipher(true)).get('transcription')).toBe('sk-secret-value')
  })

  it('falls back to a private plain file without one', () => {
    const path = join(dir, 'secrets.json')
    const store = new SecretStore(path, cipher(false))
    store.set('cleanup', 'sk-plain')
    expect(store.encrypted).toBe(false)
    expect(new SecretStore(path, cipher(false)).get('cleanup')).toBe('sk-plain')
  })

  it('moves the old single speech-to-text key to the current provider', () => {
    const path = join(dir, 'secrets.json')
    const store = new SecretStore(path, cipher(true))
    store.set('transcription', 'gsk-old')
    store.migrateTranscriptionKey('transcription:groq')
    expect(store.get('transcription')).toBeNull()
    expect(store.get('transcription:groq')).toBe('gsk-old')
    expect(new SecretStore(path, cipher(true)).get('transcription:groq')).toBe('gsk-old')

    // A key already saved for that provider is kept.
    store.set('transcription', 'sk-stale')
    store.set('transcription:openai', 'sk-new')
    store.migrateTranscriptionKey('transcription:openai')
    expect(store.get('transcription:openai')).toBe('sk-new')
    expect(store.get('transcription')).toBeNull()
  })

  it('moves the legacy cleanup key to the selected provider', () => {
    const path = join(dir, 'cleanup-secrets.json')
    const store = new SecretStore(path, cipher(false))
    store.set('cleanup', 'sk-old-cleanup')
    store.migrateCleanupKey('cleanup:groq')
    expect(store.get('cleanup')).toBeNull()
    expect(store.get('cleanup:groq')).toBe('sk-old-cleanup')
  })

  it('clears a secret with null or blank input', () => {
    const store = new SecretStore(join(dir, 'secrets.json'), cipher(true))
    store.set('cleanup', 'value')
    store.set('cleanup', null)
    expect(store.get('cleanup')).toBeNull()
    store.set('cleanup', 'value')
    store.set('cleanup', '   ')
    expect(store.get('cleanup')).toBeNull()
  })

  it('treats an undecryptable secret as missing', () => {
    const path = join(dir, 'secrets.json')
    new SecretStore(path, cipher(true)).set('cleanup', 'value')
    const broken: SecretCipher = {
      isAvailable: () => true,
      encrypt: (plain) => Buffer.from(plain),
      decrypt: () => {
        throw new Error('keychain item not found')
      },
    }
    expect(new SecretStore(path, broken).get('cleanup')).toBeNull()
  })
})

describe('settings migration', () => {
  it('moves an OpenAI user off a retiring transcription model once, and remembers why', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(path, JSON.stringify({ transcription: { provider: 'openai', model: 'gpt-4o-transcribe' } }))
    const store = new SettingsStore(path, 'darwin')
    expect(store.get().transcription).toMatchObject({ model: 'gpt-transcribe', migratedFrom: 'gpt-4o-transcribe' })
    // Written back, so the notice survives a restart until it is dismissed.
    expect(JSON.parse(readFileSync(path, 'utf8')).transcription.model).toBe('gpt-transcribe')

    store.update({ transcription: { migratedFrom: null } })
    expect(new SettingsStore(path, 'darwin').get().transcription).toMatchObject({ model: 'gpt-transcribe', migratedFrom: null })
  })

  it('leaves self-hosted and Groq models alone', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(
      path,
      JSON.stringify({ transcription: { provider: 'custom', baseUrl: 'http://localhost:8000/v1', model: 'whisper-1' } }),
    )
    expect(new SettingsStore(path, 'darwin').get().transcription).toMatchObject({ model: 'whisper-1', migratedFrom: null })
    writeFileSync(path, JSON.stringify({ transcription: { provider: 'groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3' } }))
    expect(new SettingsStore(path, 'darwin').get().transcription).toMatchObject({ model: 'whisper-large-v3', migratedFrom: null })
  })

  it('treats a custom provider pointed at OpenAI as OpenAI', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(
      path,
      JSON.stringify({ transcription: { provider: 'custom', baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' } }),
    )
    expect(new SettingsStore(path, 'darwin').get().transcription).toMatchObject({ model: 'gpt-transcribe', migratedFrom: 'whisper-1' })
  })

  it('migrates only once, so a model picked by hand afterwards stays', () => {
    const path = join(dir, 'settings.json')
    writeFileSync(path, JSON.stringify({ transcription: { provider: 'openai', model: 'gpt-4o-transcribe' } }))
    const store = new SettingsStore(path, 'darwin')
    store.update({ transcription: { model: 'whisper-1', migratedFrom: null } })
    expect(new SettingsStore(path, 'darwin').get().transcription).toMatchObject({ model: 'whisper-1', migratedFrom: null })
  })

  it('never reads an unrecognised audio retention as "delete now"', () => {
    const path = join(dir, 'settings.json')
    for (const value of [null, 'abc', -3, 0]) {
      writeFileSync(path, JSON.stringify({ meetings: { audioRetentionDays: value } }))
      expect(new SettingsStore(path, 'darwin').get().meetings.audioRetentionDays).toBe('forever')
    }
  })

  it('keeps meeting audio for 30 days by default', () => {
    expect(new SettingsStore(join(dir, 'settings.json'), 'darwin').get().meetings.audioRetentionDays).toBe(30)
  })
})
