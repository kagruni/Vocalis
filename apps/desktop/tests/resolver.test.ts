import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultSettings, mergeSettings } from '@undertone/core/defaults'
import type { DeepPartial, Settings } from '@undertone/core/types'
import { ChatEndpointModel, ClaudeModel, cleanupSecretId } from '@undertone/core/providers'
import { ProviderResolver } from '../src/main/providers/resolver'
import { SecretStore } from '../src/main/store/secretStore'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vocalis-resolver-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function setup(patch: DeepPartial<Settings> = {}, env: NodeJS.ProcessEnv = {}) {
  let settings = mergeSettings(defaultSettings('darwin'), patch)
  const secrets = new SecretStore(join(dir, 'secrets.json'), {
    isAvailable: () => false,
    encrypt: (plain) => Buffer.from(plain),
    decrypt: (encrypted) => encrypted.toString(),
  })
  const resolver = new ProviderResolver(() => settings, secrets, env)
  return {
    resolver,
    secrets,
    change: (next: DeepPartial<Settings>) => {
      settings = mergeSettings(settings, next)
    },
  }
}

const GROQ = 'https://api.groq.com/openai/v1'

describe('ProviderResolver', () => {
  it('reports where each key would come from', () => {
    const none = setup()
    expect(none.resolver.secretStatus()).toEqual({ transcription: 'none', cleanup: 'none' })

    const fromEnv = setup({}, { OPENAI_API_KEY: 'sk-env', ANTHROPIC_API_KEY: 'sk-ant-env' })
    expect(fromEnv.resolver.secretStatus()).toEqual({ transcription: 'environment', cleanup: 'environment' })

    const stored = setup()
    stored.secrets.set('transcription:openai', 'sk-a')
    stored.secrets.set(cleanupSecretId('anthropic'), 'sk-b')
    expect(stored.resolver.secretStatus()).toEqual({ transcription: 'stored', cleanup: 'stored' })
  })

  it('only reads the environment variable that belongs to the chosen provider', () => {
    const t = setup({ transcription: { provider: 'groq', baseUrl: GROQ } }, { OPENAI_API_KEY: 'sk-openai' })
    expect(t.resolver.secretStatus().transcription).toBe('none')
  })

  it('reuses the speech key for cleanup when both go to the same service', () => {
    const t = setup({
      transcription: { provider: 'groq', baseUrl: GROQ },
      cleanup: { provider: 'openai-compatible', baseUrl: `${GROQ}/`, model: 'llama' },
    })
    t.secrets.set('transcription:groq', 'gsk-one')
    expect(t.resolver.secretStatus().cleanup).toBe('reused')

    t.change({ cleanup: { baseUrl: 'http://localhost:11434/v1' } })
    expect(t.resolver.secretStatus().cleanup).toBe('none')
  })

  it('refuses to send audio to a hosted service without a key', async () => {
    const t = setup()
    await expect(
      t.resolver.transcribe({ wav: Buffer.alloc(44), language: 'auto', vocabulary: [] }),
    ).rejects.toThrow('Add an OpenAI speech-to-text API key in Settings')
  })

  it('reuses the selected hosted cleanup provider key without crossing providers', () => {
    const same = setup({ cleanup: { provider: 'groq', model: 'llama-3.1-8b-instant' } })
    same.secrets.set('transcription:groq', 'gsk-one')
    expect(same.resolver.secretStatus().cleanup).toBe('reused')
    expect(same.resolver.languageModel('dictation')).toBeInstanceOf(ChatEndpointModel)

    same.secrets.set(cleanupSecretId('groq'), 'gsk-override')
    expect(same.resolver.secretStatus().cleanup).toBe('stored')

    const wrong = setup({ cleanup: { provider: 'groq' } })
    wrong.secrets.set('transcription:groq', null)
    wrong.secrets.set(cleanupSecretId('groq'), null)
    wrong.secrets.set('transcription:openai', 'sk-one')
    expect(wrong.resolver.secretStatus().cleanup).toBe('none')
  })

  it('uses a matching provider environment key for cleanup', () => {
    const t = setup({ cleanup: { provider: 'mistral' } }, { MISTRAL_API_KEY: 'mist-env' })
    expect(t.resolver.secretStatus().cleanup).toBe('reused')
  })

  it('reuses a custom transcription key when its URL is the selected hosted service', () => {
    const t = setup({
      transcription: { provider: 'custom', baseUrl: 'https://api.openai.com/v1' },
      cleanup: { provider: 'openai', model: 'gpt-6.2-sol' },
    })
    t.secrets.set('transcription:custom', 'sk-custom-openai')
    expect(t.resolver.secretStatus().cleanup).toBe('reused')
    expect(t.resolver.languageModel('dictation')).toBeInstanceOf(ChatEndpointModel)
  })

  it('fails clearly when a hosted cleanup provider has no key', async () => {
    const t = setup({ cleanup: { provider: 'openai', model: 'gpt-6.2-sol' } })
    await expect(t.resolver.languageModel('dictation')?.complete({ system: 's', user: 'u' })).rejects.toThrow('Add an OpenAI API key in Settings')
  })

  it('does not send a legacy generic cleanup key to a newly selected hosted provider', () => {
    const t = setup({ cleanup: { provider: 'groq' } })
    t.secrets.set('cleanup', 'old-anthropic-key')
    expect(t.resolver.secretStatus().cleanup).toBe('none')
  })

  it('builds the cleanup model the settings ask for, and none when cleanup is off', () => {
    const t = setup()
    expect(t.resolver.languageModel('dictation')).toBeInstanceOf(ClaudeModel)
    expect(t.resolver.languageModel('dictation')?.label).toBe('claude-opus-5-5')

    t.change({ cleanup: { provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', model: 'llama3.3' } })
    expect(t.resolver.languageModel('dictation')).toBeInstanceOf(ChatEndpointModel)
    expect(t.resolver.languageModel('dictation')?.label).toBe('llama3.3')

    t.change({ cleanup: { enabled: false } })
    expect(t.resolver.languageModel('dictation')).toBeNull()
  })

  it('switches dictation and meetings separately, and always answers a direct request', () => {
    const allowed = (cleanup: { enabled: boolean; meetings?: boolean }): string[] => {
      const { resolver } = setup({ cleanup })
      return (['dictation', 'meetings', 'links', 'request'] as const).filter((use) => resolver.languageModel(use) !== null)
    }
    expect(allowed({ enabled: false, meetings: true })).toEqual(['meetings', 'links', 'request'])
    expect(allowed({ enabled: true, meetings: false })).toEqual(['dictation', 'links', 'request'])
    expect(allowed({ enabled: false, meetings: false })).toEqual(['request'])
  })

  it('keeps one client until the configuration or key changes', () => {
    const t = setup()
    const first = t.resolver.languageModel('dictation')
    expect(t.resolver.languageModel('dictation')).toBe(first)

    t.secrets.set(cleanupSecretId('anthropic'), 'sk-ant-new')
    const second = t.resolver.languageModel('dictation')
    expect(second).not.toBe(first)

    t.change({ cleanup: { model: 'claude-haiku-5-5' } })
    expect(t.resolver.languageModel('dictation')).not.toBe(second)
  })

  it('turns failures into a readable check result', async () => {
    const t = setup({ cleanup: { enabled: false, meetings: false } })
    const result = await t.resolver.test()
    expect(result.transcription).toEqual({ ok: false, detail: 'Add an OpenAI speech-to-text API key in Settings' })
    expect(result.cleanup).toEqual({ ok: true, detail: 'Cleanup is switched off' })
  })
})
