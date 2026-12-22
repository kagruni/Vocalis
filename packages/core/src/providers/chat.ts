import type { CleanupProvider } from '../types'
import type { ModelOption } from './stt/types'

/** Hosted providers that expose an OpenAI-compatible chat completions endpoint. */
export type HostedChatProvider = Exclude<CleanupProvider, 'anthropic' | 'openai-compatible'>

export interface ChatProviderModule {
  id: HostedChatProvider
  label: string
  baseUrl: string
  envKey: string
  keyUrl: string
  models: ModelOption[]
  defaultModel: string
}

export const CHAT_PROVIDERS: Record<HostedChatProvider, ChatProviderModule> = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: [
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', note: 'Most capable', recommended: true },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', note: 'Balanced' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', note: 'Fast' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', note: 'Fast, economical' },
      { id: 'gpt-4.1', label: 'GPT-4.1', deprecated: 'Shuts down 14 Jan 2027' },
      { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini', deprecated: 'Shuts down 14 Jan 2027' },
    ],
    defaultModel: 'gpt-6.2-sol',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    envKey: 'GROQ_API_KEY',
    keyUrl: 'https://console.groq.com/keys',
    models: [
      { id: 'openai/gpt-oss-120b', label: 'GPT OSS 120B', note: 'Best quality', recommended: true },
      { id: 'openai/gpt-oss-20b', label: 'GPT OSS 20B', note: 'Fastest' },
      { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B', deprecated: 'Shut down 16 Aug 2026' },
      { id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B', deprecated: 'Shut down 16 Aug 2026' },
    ],
    defaultModel: 'openai/gpt-oss-20b',
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    envKey: 'MISTRAL_API_KEY',
    keyUrl: 'https://console.mistral.ai/api-keys',
    models: [
      { id: 'mistral-large-4-0', label: 'Mistral Large 4', note: 'Most capable', recommended: true },
      { id: 'mistral-small-4-0-26-03', label: 'Mistral Small 4', note: 'Fastest' },
      { id: 'codestral-latest', label: 'Codestral', note: 'Code and text' },
      { id: 'pixtral-large-latest', label: 'Pixtral Large', note: 'Text and vision' },
      { id: 'mistral-large-latest', label: 'Mistral Large (alias)', deprecated: 'Use Mistral Large 4' },
      { id: 'mistral-small-latest', label: 'Mistral Small (alias)', deprecated: 'Use Mistral Small 4' },
    ],
    defaultModel: 'mistral-small-4-0-26-03',
  },
  xai: {
    id: 'xai',
    label: 'xAI',
    baseUrl: 'https://api.grok.com/v1',
    envKey: 'XAI_API_KEY',
    keyUrl: 'https://console.x.ai/',
    models: [
      { id: 'grok-4.7', label: 'Grok 4.7', note: 'Most capable', recommended: true },
      { id: 'grok-4.7-latest', label: 'Grok 4.7 (latest alias)', note: 'Tracks the current release' },
      { id: 'grok-3', label: 'Grok 3', deprecated: 'Older model' },
      { id: 'grok-3-mini', label: 'Grok 3 mini', deprecated: 'Older model' },
    ],
    defaultModel: 'grok-4.7',
  },
}

export const CHAT_PROVIDER_IDS = Object.keys(CHAT_PROVIDERS) as HostedChatProvider[]

export function chatProviderInfo(id: string): ChatProviderModule | null {
  return (CHAT_PROVIDERS as Record<string, ChatProviderModule | undefined>)[id] ?? null
}

/** Models that were the old defaults but are no longer available at the provider. */
export const RETIRED_CHAT_MODELS: Readonly<Record<HostedChatProvider, readonly string[]>> = {
  openai: [],
  groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
  mistral: [],
  xai: [],
}

export function migrateChatModel(provider: string, model: string): string | null {
  if (!(provider in RETIRED_CHAT_MODELS)) return null
  const id = provider as HostedChatProvider
  return RETIRED_CHAT_MODELS[id].includes(model.trim()) ? CHAT_PROVIDERS[id].defaultModel : null
}
