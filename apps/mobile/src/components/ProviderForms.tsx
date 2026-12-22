import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { CLAUDE_MODELS, TRANSCRIPTION_PRESETS } from '@undertone/core/defaults'
import type { CleanupProvider, ProviderCheck, SecretId, TranscriptionProvider } from '@undertone/core/types'
import { transcriptionRetirementWarning } from '../lib/settings'
import { useApp } from '../state/AppState'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { Button, Card, ChoiceList, Field, Notice, Segmented, ToggleRow, type } from './ui'
import { t } from '../i18n'

/** "sk-…a1b2": enough to recognise a key without showing it. */
function maskKey(key: string): string {
  return key.length <= 8 ? '••••' : `${key.slice(0, 3)}…${key.slice(-4)}`
}

/** A saved key is shown masked; typing a new one and saving replaces it. Keys go to the Keychain/Keystore only. */
export function KeyField({ id, label, placeholder, hint }: { id: SecretId; label: string; placeholder: string; hint?: string }) {
  const { keys, setKey } = useApp()
  const { colors } = useTheme()
  const saved = keys[id]
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)

  const store = async (value: string | null) => {
    setBusy(true)
    try {
      await setKey(id, value)
      setDraft('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <View style={{ marginBottom: spacing.md }}>
      <Field
        label={label}
        placeholder={saved ? t('providerForms.saved', { key: maskKey(saved) }) : placeholder}
        value={draft}
        onChangeText={setDraft}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        textContentType="password"
        onSubmitEditing={() => draft.trim() && void store(draft)}
        hint={hint}
        style={{ marginBottom: spacing.sm }}
      />
      <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center' }}>
        <Button small kind="primary" label={saved ? t('providerForms.replaceKey') : t('providerForms.saveKey')} disabled={!draft.trim()} busy={busy} onPress={() => void store(draft)} />
        {saved ? <Button small kind="danger" label={t('common.remove')} onPress={() => void store(null)} /> : null}
        {saved ? <Text style={[type.footnote, { color: colors.good }]}>{t('providerForms.storedSecurelyOnThis')}</Text> : null}
      </View>
    </View>
  )
}

/** Runs one provider check and shows the answer. */
export function TestButton({ run, label = t('providerForms.test') }: { run(): Promise<ProviderCheck>; label?: string }) {
  const [result, setResult] = useState<ProviderCheck | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <View style={{ marginTop: spacing.sm }}>
      <Button
        label={label}
        busy={busy}
        onPress={() => {
          setBusy(true)
          setResult(null)
          void run()
            .then(setResult)
            .finally(() => setBusy(false))
        }}
      />
      {result ? (
        <View style={{ marginTop: spacing.sm }}>
          <Notice tone={result.ok ? 'good' : 'bad'}>{result.detail}</Notice>
        </View>
      ) : null}
    </View>
  )
}

const TRANSCRIPTION_OPTIONS = (Object.keys(TRANSCRIPTION_PRESETS) as TranscriptionProvider[]).map((provider) => ({
  value: provider,
  label: provider === 'custom' ? t('providerForms.custom') : TRANSCRIPTION_PRESETS[provider].label,
}))

/** Lets a text field be edited freely and saves it when editing ends. */
function useDraft(value: string, save: (next: string) => void): [string, (next: string) => void, () => void] {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return [draft, setDraft, () => draft.trim() !== value && save(draft.trim())]
}

export function SpeechProviderForm() {
  const { settings, updateSettings, providers } = useApp()
  const { transcription } = settings
  const [baseUrl, setBaseUrl, commitBaseUrl] = useDraft(transcription.baseUrl, (next) => updateSettings({ transcription: { baseUrl: next } }))
  const [model, setModel, commitModel] = useDraft(transcription.model, (next) => updateSettings({ transcription: { model: next } }))
  const custom = transcription.provider === 'custom'

  return (
    <Card style={{ padding: spacing.lg }}>
      <Segmented
        label={t('providerForms.speechToTextService')}
        options={TRANSCRIPTION_OPTIONS}
        value={transcription.provider}
        onChange={(provider) =>
          updateSettings({
            transcription: { provider, baseUrl: TRANSCRIPTION_PRESETS[provider].baseUrl, model: TRANSCRIPTION_PRESETS[provider].model },
          })
        }
      />
      <View style={{ height: spacing.md }} />
      {custom ? (
        <Field
          label={t('providerForms.serverAddress')}
          value={baseUrl}
          onChangeText={setBaseUrl}
          onEndEditing={commitBaseUrl}
          onBlur={commitBaseUrl}
          placeholder="https://whisper.example.com/v1"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          hint={t('providerForms.anyServerWithAn')}
        />
      ) : null}
      <Field
        label={t('providerForms.model')}
        value={model}
        onChangeText={setModel}
        onEndEditing={commitModel}
        onBlur={commitModel}
        autoCapitalize="none"
        autoCorrect={false}
        hint={transcriptionRetirementWarning(transcription) ?? undefined}
      />
      <KeyField
        id="transcription"
        label={custom ? t('providerForms.apiKeyIfYour') : t('providerForms.apiKey', { label: TRANSCRIPTION_PRESETS[transcription.provider].label })}
        placeholder={t('providerForms.pasteYourKey')}
      />
      <TestButton run={() => providers.testTranscription()} label={t('providerForms.testSpeechToText')} />
    </Card>
  )
}

// Mobile still stores one cleanup key and a free-form endpoint. Keep its existing choices until
// provider-specific key storage is available there; the desktop settings expose hosted presets.
const CLEANUP_OPTIONS = (['anthropic', 'openai-compatible'] as CleanupProvider[]).map((provider) => ({
  value: provider,
  label: provider === 'anthropic' ? t('providerForms.claude') : t('providerForms.openaiCompatible'),
}))

export function CleanupProviderForm() {
  const { settings, updateSettings, providers } = useApp()
  const { cleanup } = settings
  const [baseUrl, setBaseUrl, commitBaseUrl] = useDraft(cleanup.baseUrl, (next) => updateSettings({ cleanup: { baseUrl: next } }))
  const [model, setModel, commitModel] = useDraft(cleanup.model, (next) => updateSettings({ cleanup: { model: next } }))
  const claude = cleanup.provider === 'anthropic'

  return (
    <View>
      <Card style={{ marginBottom: spacing.md }}>
        <ToggleRow
          label={t('providerForms.cleanUpDictations')}
          detail={t('providerForms.removesFillerWordsFixes')}
          value={cleanup.enabled}
          onChange={(enabled) => updateSettings({ cleanup: { enabled } })}
          last
        />
      </Card>
      {cleanup.enabled ? (
        <Card style={{ padding: spacing.lg }}>
          <Segmented
            label={t('providerForms.cleanupModelProvider')}
            options={CLEANUP_OPTIONS}
            value={cleanup.provider}
            onChange={(provider) =>
              updateSettings({
                cleanup: provider === 'anthropic' ? { provider, model: CLAUDE_MODELS[0]?.id ?? cleanup.model } : { provider, model: 'gpt-5-mini' },
              })
            }
          />
          <View style={{ height: spacing.md }} />
          {claude ? (
            <View style={{ marginBottom: spacing.md }}>
              <ChoiceList
                options={CLAUDE_MODELS.map((option) => ({ value: option.id, label: option.label, detail: option.note }))}
                value={cleanup.model}
                onChange={(next) => updateSettings({ cleanup: { model: next } })}
              />
            </View>
          ) : (
            <>
              <Field
                label={t('providerForms.endpoint')}
                value={baseUrl}
                onChangeText={setBaseUrl}
                onEndEditing={commitBaseUrl}
                onBlur={commitBaseUrl}
                placeholder="https://api.example.com/v1"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                hint={t('providerForms.anyOpenaiStyleChat')}
              />
              <Field label={t('providerForms.model')} value={model} onChangeText={setModel} onEndEditing={commitModel} onBlur={commitModel} autoCapitalize="none" autoCorrect={false} />
            </>
          )}
          <KeyField
            id="cleanup"
            label={claude ? t('providerForms.anthropicApiKey') : t('providerForms.apiKey2')}
            placeholder={t('providerForms.pasteYourKey')}
            hint={claude ? undefined : t('providerForms.leaveEmptyToReuse')}
          />
          <TestButton run={() => providers.testCleanup()} label={t('providerForms.testCleanup')} />
        </Card>
      ) : null}
    </View>
  )
}
