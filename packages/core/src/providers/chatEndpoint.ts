import { ProviderError, errorFromResponse } from './errors'
import { globalFetch, joinUrl, withTimeout, type Fetch, type HttpResponse } from './http'
import type { ChatTurn, CompletionOptions, LanguageModel } from './languageModel'
import type { Prompt } from '../prompts'

/**
 * A model behind an OpenAI-style `/chat/completions` endpoint: a local server such as Ollama or
 * LM Studio, or a hosted one such as Groq. Claude does not go through here; see `claude.ts`.
 */
export class ChatEndpointModel implements LanguageModel {
  readonly label: string

  constructor(
    private readonly baseUrl: string,
    private readonly model: string,
    private readonly apiKey: string | null,
    private readonly options: { fetch?: Fetch; service?: string; missingKeyMessage?: string } = {},
  ) {
    this.label = model
  }

  complete(prompt: Prompt, options?: CompletionOptions): Promise<string> {
    if (!prompt.image) return this.send(prompt.system, [{ role: 'user', content: prompt.user }], options)
    const picture = `data:${prompt.image.mediaType};base64,${prompt.image.base64}`
    const content = [
      { type: 'image_url', image_url: { url: picture } },
      { type: 'text', text: prompt.user },
    ]
    return this.send(prompt.system, [{ role: 'user', content }], options)
  }

  chat(system: string, turns: ChatTurn[], options?: CompletionOptions): Promise<string> {
    return this.send(system, turns, options)
  }

  private async send(
    system: string,
    turns: { role: string; content: unknown }[],
    options: CompletionOptions = {},
  ): Promise<string> {
    const { signal } = options
    if (!this.apiKey && this.options.missingKeyMessage) throw new ProviderError(this.options.missingKeyMessage)
    let response: HttpResponse
    try {
      response = await (this.options.fetch ?? globalFetch)(joinUrl(this.baseUrl, 'chat/completions'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.model,
          messages: [{ role: 'system', content: system }, ...turns],
        }),
        signal: withTimeout(signal, options.timeoutMs ?? 45_000),
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new ProviderError(`Could not reach the cleanup model at ${this.baseUrl}`)
    }
    if (!response.ok) throw await errorFromResponse(this.options.service ?? 'The cleanup model', response)

    const body = (await response.json()) as { choices?: { message?: { content?: unknown } }[] }
    const content = body.choices?.[0]?.message?.content
    if (typeof content !== 'string') throw new ProviderError('The cleanup model returned no text')
    return content
  }
}
