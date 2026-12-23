import { useCallback, useEffect, useState } from 'react'
import { CLAUDE_MODELS, CLEANUP_PROVIDER_LABELS, DEFAULT_CLAUDE_MODEL, DEFAULT_STREAMING_DELAY, STREAMING_DELAYS } from '@undertone/core/defaults'
import type {
  CleanupProvider,
  ProviderCheck,
  ProviderTestResult,
  SecretSource,
  SecretStatus,
  StreamingDelay,
  TranscriptionProvider,
  TranscriptionSecretId,
} from '@undertone/core/types'
import {
  CURRENT_OPENAI_TRANSCRIPTION_MODEL,
  CHAT_PROVIDERS,
  CHAT_PROVIDER_IDS,
  chatProviderInfo,
  cleanupSecretId,
  TRANSCRIPTION_PROVIDER_IDS,
  isOpenAITranscription,
  isRetiringTranscriptionModel,
  modelAllowedFor,
  providerInfo,
  streamingProvider,
  supportsStreaming,
  transcriptionSecretId,
} from '@undertone/core/providers'
import { streamingModel } from '@undertone/core/streaming'
import { bridge } from '../../../shared/bridge'
import { Row, Section, Toggle } from '../../components'
import { retirementDay } from '../Home'
import { TextSetting, type TabProps } from './fields'
import { ModelPicker } from './ModelPicker'
import { SecretField } from './SecretField'

/** The speech-to-text and cleanup services, their keys, and a check that both answer. */
export function ModelsTab({ settings, info, update }: TabProps) {
  const [secrets, setSecrets] = useState<SecretStatus | null>(null)
  const [test, setTest] = useState<ProviderTestResult | 'running' | null>(null)

  const refreshSecrets = useCallback(() => void bridge.invoke('secrets:status').then(setSecrets), [])
  // Which keys count as available depends on the chosen providers, so re-check when they change.
  useEffect(refreshSecrets, [refreshSecrets, settings.transcription, settings.cleanup])

  const { transcription, cleanup } = settings
  const provider = providerInfo(transcription.provider)
  const cleanupProvider = chatProviderInfo(cleanup.provider)
  // A self-hosted server may call its model whisper-1 and keep it; only OpenAI's own is going away.
  const retiring = isOpenAITranscription(transcription) && isRetiringTranscriptionModel(transcription.model)
  // A custom address pointing at OpenAI streams as OpenAI.
  const live = streamingProvider(transcription)
  const canStream = supportsStreaming(live)
  const streamingOn = (transcription.streaming ?? 'auto') !== 'off'

  const chooseTranscription = (id: TranscriptionProvider): void => {
    const next = providerInfo(id)
    // Model ids mean nothing to another service; start from the new one's defaults.
    update({ transcription: { provider: id, baseUrl: next.baseUrl, model: next.defaultModel, liveModel: next.defaultLiveModel ?? '' } })
  }
  const chooseCleanup = (provider: CleanupProvider): void => {
    // Claude model ids mean nothing to another endpoint, and vice versa.
    const hosted = CHAT_PROVIDERS[provider as keyof typeof CHAT_PROVIDERS]
    update({
      cleanup: {
        provider,
        model: provider === 'anthropic' ? DEFAULT_CLAUDE_MODEL : hosted?.defaultModel ?? '',
        ...(hosted ? { baseUrl: hosted.baseUrl } : {}),
      },
    })
  }
  const runTest = (): void => {
    setTest('running')
    void bridge.invoke('providers:test').then(setTest)
  }

  return (
    <>
      <Section title="Speech-to-text model">
        <Row title="Provider" detail="The service that turns your speech into text. Each one has its own models and key.">
          <select value={transcription.provider} onChange={(event) => chooseTranscription(event.target.value as TranscriptionProvider)}>
            {TRANSCRIPTION_PROVIDER_IDS.map((id) => (
              <option key={id} value={id}>
                {providerInfo(id).label}
              </option>
            ))}
          </select>
        </Row>
        {transcription.provider === 'custom' && (
          <Row title="Base URL" detail="Any server that speaks the OpenAI transcription API, for example a local Whisper server.">
            <TextSetting value={transcription.baseUrl} onCommit={(baseUrl) => update({ transcription: { baseUrl } })} placeholder={provider.baseUrl} />
          </Row>
        )}
        <Row
          title="Model"
          detail={
            retiring ? (
              <span className="row-warning">
                OpenAI shuts this model down on {retirementDay()}.{' '}
                <button type="button" className="link-button" onClick={() => update({ transcription: { model: CURRENT_OPENAI_TRANSCRIPTION_MODEL } })}>
                  Switch to {CURRENT_OPENAI_TRANSCRIPTION_MODEL}
                </button>
              </span>
            ) : (
              'Used for dictations sent when you stop, and for meetings recorded in pieces.'
            )
          }
        >
          <ModelPicker
            options={provider.fileModels}
            value={transcription.model}
            fallback={provider.defaultModel}
            onChange={(model) => update({ transcription: { model } })}
          />
        </Row>
        <Row
          title="API key"
          detail={
            provider.needsKey ? (
              <>
                Each provider keeps its own key.
                {provider.keyUrl && (
                  <>
                    {' '}
                    <a href={provider.keyUrl} target="_blank" rel="noreferrer">
                      Get a key
                    </a>
                  </>
                )}
              </>
            ) : (
              'Leave empty if your server does not need one.'
            )
          }
        >
          <SecretField
            key={transcription.provider}
            id={transcriptionSecretId(transcription.provider)}
            source={secrets?.transcription}
            envHint={provider.envKey}
            service={provider.label}
            onSaved={setSecrets}
          />
        </Row>
        {canStream ? (
          <Row
            title="Stream while I speak"
            detail={`Sends audio to ${live.label} while you talk, so text is ready the moment you stop and meeting transcripts appear live. Only speech is sent from meetings, not the silence between.`}
          >
            <Toggle
              label="Stream while I speak"
              checked={streamingOn}
              onChange={(on) => update({ transcription: { streaming: on ? 'auto' : 'off' } })}
            />
          </Row>
        ) : (
          <Row title="Stream while I speak" detail="This provider transcribes when you stop. Meetings are transcribed in short pieces.">
            {null}
          </Row>
        )}
        {canStream && streamingOn && (
          <>
            <Row title="Live model" detail="The model that transcribes as you speak.">
              <ModelPicker
                options={live.liveModels}
                value={streamingModel(transcription).model}
                fallback={live.defaultLiveModel ?? ''}
                onChange={(liveModel) => update({ transcription: { liveModel } })}
              />
            </Row>
            {live.liveDelays && (
              <Row title="Live delay" detail="Lower shows words sooner; higher waits for more context and gets more of them right.">
                <select
                  value={transcription.delay ?? DEFAULT_STREAMING_DELAY}
                  onChange={(event) => update({ transcription: { delay: event.target.value as StreamingDelay } })}
                >
                  {STREAMING_DELAYS.map((delay) => (
                    <option key={delay.id} value={delay.id}>
                      {delay.label}
                    </option>
                  ))}
                </select>
              </Row>
            )}
          </>
        )}
      </Section>

      <Section title="Cleanup model">
        <Row
          title="Clean up dictation"
          detail="Removes filler, fixes punctuation and follows your style. Off means the raw transcript is typed."
        >
          <Toggle label="Clean up dictation" checked={cleanup.enabled} onChange={(enabled) => update({ cleanup: { enabled } })} />
        </Row>
        <Row
          title="Use for meetings"
          detail="Writes the notes, title and to-dos, translates the live transcript when you pick a language, suggests speaker names and answers your questions. Off means you only get the transcript."
        >
          <Toggle
            label="Use for meetings"
            checked={modelAllowedFor(cleanup, 'meetings')}
            onChange={(meetings) => update({ cleanup: { meetings } })}
          />
        </Row>
        <p className="card-note">Command mode, Polish and screen questions use this model whenever you run them, even with both switched off.</p>
        <Row title="Provider">
          <select value={cleanup.provider} onChange={(event) => chooseCleanup(event.target.value as CleanupProvider)}>
            {(['anthropic', ...CHAT_PROVIDER_IDS, 'openai-compatible'] as CleanupProvider[]).map((provider) => (
              <option key={provider} value={provider}>
                {CLEANUP_PROVIDER_LABELS[provider]}
              </option>
            ))}
          </select>
        </Row>
        {cleanup.provider === 'anthropic' ? (
          <Row title="Model" detail="Opus gives the best edits; Haiku responds fastest.">
            <select value={cleanup.model} onChange={(event) => update({ cleanup: { model: event.target.value } })}>
              {CLAUDE_MODELS.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label} · {model.note}
                </option>
              ))}
            </select>
          </Row>
        ) : cleanup.provider === 'openai-compatible' ? (
          <>
            <Row title="Base URL" detail="Any server that speaks the OpenAI chat completions API, such as Ollama or LM Studio.">
              <TextSetting value={cleanup.baseUrl} onCommit={(baseUrl) => update({ cleanup: { baseUrl } })} placeholder="http://localhost:11434/v1" />
            </Row>
            <Row title="Model">
              <TextSetting value={cleanup.model} onCommit={(model) => update({ cleanup: { model } })} placeholder="llama3.3" />
            </Row>
          </>
        ) : (
          <Row title="Model" detail={`Uses the ${CLEANUP_PROVIDER_LABELS[cleanup.provider]} chat API.`}>
            <ModelPicker
              options={CHAT_PROVIDERS[cleanup.provider as keyof typeof CHAT_PROVIDERS]?.models ?? []}
              value={cleanup.model}
              fallback={CHAT_PROVIDERS[cleanup.provider as keyof typeof CHAT_PROVIDERS]?.defaultModel ?? ''}
              onChange={(model) => update({ cleanup: { model } })}
            />
          </Row>
        )}
        <Row
          title="API key"
          detail={
            cleanup.provider === 'anthropic'
              ? undefined
              : cleanup.provider === 'openai-compatible'
                ? 'A matching speech-to-text key is reused when this endpoint is the same service.'
                : (
                    <>
                      The matching speech-to-text key is reused automatically. You can save a separate key here if needed.
                      {cleanupProvider?.keyUrl && (
                        <>
                          {' '}
                          <a href={cleanupProvider.keyUrl} target="_blank" rel="noreferrer">
                            Get a key
                          </a>
                        </>
                      )}
                    </>
                  )
          }
        >
          <SecretField
            id={cleanupSecretId(cleanup.provider)}
            source={secrets?.cleanup}
            envHint={cleanup.provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : null}
            service={cleanup.provider === 'anthropic' ? 'Claude' : cleanup.provider === 'openai-compatible' ? undefined : CLEANUP_PROVIDER_LABELS[cleanup.provider]}
            onSaved={setSecrets}
          />
        </Row>
        <Row title="Check the connection" detail="Sends one second of silence and a one-word prompt to confirm both models respond.">
          <button type="button" className="button" disabled={test === 'running'} onClick={runTest}>
            {test === 'running' ? 'Checking…' : 'Run check'}
          </button>
        </Row>
        {test && test !== 'running' && (
          <div className="checks">
            <CheckLine name="Speech-to-text" check={test.transcription} />
            <CheckLine name="Cleanup" check={test.cleanup} />
          </div>
        )}
        {!info.secretsEncrypted && (
          <p className="card-note">No system keychain is available, so keys are stored unencrypted in a file only your user can read.</p>
        )}
      </Section>
    </>
  )
}

function CheckLine({ name, check }: { name: string; check: ProviderCheck }) {
  return (
    <div className={check.ok ? 'check-line is-good' : 'check-line is-bad'}>
      <strong>{name}</strong>
      <span>{check.detail}</span>
    </div>
  )
}
