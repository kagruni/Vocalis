import * as Clipboard from 'expo-clipboard'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { describeError } from '@undertone/core/providers'
import { countWords } from '@undertone/core/text'
import { useMicrophoneAccess } from '../components/DictationPanel'
import { MicButton } from '../components/MicButton'
import { Button, Card, Field, Notice, Screen, Section, type } from '../components/ui'
import { ask } from '../lib/confirm'
import { decideLink, LINK_PROMPTS } from '../lib/linkGate'
import { surfaces } from '../lib/surfaces'
import { findPolishPrompt, polishText, visiblePolishPrompts } from '../lib/writing'
import { useApp, useData, useDictation } from '../state/AppState'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

type Message = { tone: 'info' | 'good' | 'bad'; text: string } | null

/**
 * Rewrite: polish a piece of text with a saved prompt, or say what to do with it (command mode).
 * The result replaces the text here and is copied. Opened from Home, from the "Polish clipboard"
 * shortcut (`?source=clipboard&prompt=…&auto=1`) and from Android's share sheet (`?shared=…`).
 * `auto=1` polishes at once only when Undertone's own shortcut opened the link (a one-time
 * `launch` token, src/lib/linkGate.ts); from anywhere else it asks before sending the text.
 */
export default function WriteScreen() {
  const params = useLocalSearchParams<{ text?: string; prompt?: string; source?: string; shared?: string; auto?: string; launch?: string }>()
  const { settings, providers, repository, dictation, dataChanged } = useApp()
  const router = useRouter()
  const state = useDictation()
  const { colors } = useTheme()
  const [access, requestMicrophone] = useMicrophoneAccess()
  const { data: samples } = useData((store) => store.listSamples())
  const [text, setText] = useState(params.text ?? '')
  const [previous, setPrevious] = useState<string | null>(null)
  const [working, setWorking] = useState<string | null>(null)
  const [message, setMessage] = useState<Message>(null)
  const abort = useRef<AbortController | null>(null)
  /** The text a spoken command is working on; its result replaces it. */
  const commandOn = useRef<string | null>(null)
  const prompts = visiblePolishPrompts(settings.polish.prompts)
  const samplesRef = useRef(samples)
  samplesRef.current = samples

  const replace = useCallback(async (original: string, result: string, note: string) => {
    setPrevious(original)
    setText(result)
    await Clipboard.setStringAsync(result)
    setMessage({ tone: 'good', text: note })
  }, [])

  const polish = useCallback(
    async (promptId: string | null, input: string) => {
      const prompt = findPolishPrompt(settings.polish.prompts, promptId)
      abort.current?.abort()
      const controller = new AbortController()
      abort.current = controller
      setWorking(prompt?.name ?? t('write.polish'))
      setMessage(null)
      const startedAt = Date.now()
      try {
        const result = await polishText({
          text: input,
          prompt,
          model: providers.languageModel(),
          context: { app: null, bundleId: null, textBeforeCursor: null },
          category: settings.appDictationCategory,
          style: { profile: settings.voice.profile, preferences: settings.preferences, samples: samplesRef.current ?? [] },
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (result === input.trim()) {
          setMessage({ tone: 'info', text: t('write.nothingToChange') })
          return
        }
        await replace(input, result, t('write.appliedAndCopied', { name: prompt?.name ?? t('write.polish') }))
        const keep = settings.history.enabled
        await repository.addHistory({
          createdAt: startedAt,
          mode: 'polish',
          rawText: keep ? input.trim() : '',
          text: keep ? result : '',
          app: null,
          bundleId: null,
          durationMs: Date.now() - startedAt,
          wordCount: countWords(result),
          language: null,
          status: 'copied',
          warning: null,
        })
        dataChanged()
      } catch (error) {
        if (!controller.signal.aborted) setMessage({ tone: 'bad', text: describeError(error) })
      } finally {
        if (abort.current === controller) {
          abort.current = null
          setWorking(null)
        }
      }
    },
    [settings, providers, repository, dataChanged, replace],
  )

  // Where the text comes from: the clipboard (the shortcut), or Android's share sheet.
  useEffect(() => {
    let live = true
    void (async () => {
      let initial = params.text ?? ''
      if (params.shared) {
        const item = surfaces.takeSharedItem(params.shared)
        initial = item?.text ?? ''
        if (!item) setMessage({ tone: 'info', text: t('write.theSharedTextIs') })
      } else if (params.source === 'clipboard') {
        initial = await Clipboard.getStringAsync().catch(() => '')
        if (!initial.trim()) setMessage({ tone: 'info', text: t('write.theClipboardHasNo') })
      }
      if (!live) return
      setText(initial)
      if (!initial.trim()) return
      const decision = decideLink('polish', params, surfaces.consumeLaunchToken)
      if (decision === 'run') {
        void polish(params.prompt ?? null, initial)
      } else if (decision === 'confirm') {
        const prompt = LINK_PROMPTS.polish
        ask(prompt.title, prompt.message, prompt.action, () => void polish(params.prompt ?? null, initial))
      }
    })()
    return () => {
      live = false
      abort.current?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A spoken command finished: its answer replaces the text it was given.
  useEffect(() => {
    const original = commandOn.current
    if (original === null) return
    if (state.phase === 'done' && state.result) {
      commandOn.current = null
      void replace(original, state.result.text, t('write.doneAndCopied'))
      dictation.dismiss()
    } else if (state.phase === 'idle' || state.phase === 'error') {
      if (state.phase === 'idle' && state.notice) {
        commandOn.current = null
        setMessage({ tone: 'info', text: state.notice })
        dictation.dismiss()
      } else if (state.phase === 'error') {
        commandOn.current = null
        setMessage({ tone: 'bad', text: state.error?.message ?? t('write.thatDidNotWork') })
        dictation.dismiss()
      }
    }
  }, [state, dictation, replace])

  const startCommand = async () => {
    setMessage(null)
    const granted = access === 'granted' || (access === 'ask' && (await requestMicrophone()) === 'granted')
    if (!granted) {
      setMessage({ tone: 'bad', text: t('write.undertoneNeedsTheMicrophone') })
      return
    }
    commandOn.current = text
    await dictation.start({ command: { selection: text } })
  }

  const recording = state.phase === 'starting' || state.phase === 'listening'
  const commandBusy = commandOn.current !== null && (recording || state.phase === 'processing')

  return (
    <Screen lead={t('write.pasteOrTypeSome')}>
      <Field
        multiline
        value={text}
        onChangeText={(value) => {
          setText(value)
          setPrevious(null)
        }}
        placeholder={t('write.textToRewrite')}
        inputStyle={{ minHeight: 160, textAlignVertical: 'top' }}
        accessibilityLabel={t('write.textToRewrite')}
      />
      <View style={styles.actions}>
        <Button small icon="clipboard" label={t('write.paste')} onPress={() => void Clipboard.getStringAsync().then((value) => value && setText(value))} />
        <Button small icon="copy" label={t('common.copy')} disabled={!text.trim()} onPress={() => void Clipboard.setStringAsync(text).then(() => setMessage({ tone: 'good', text: t('write.copied') }))} />
        {previous !== null ? (
          <Button
            small
            icon="undo"
            label={t('write.undo')}
            onPress={() => {
              setText(previous)
              setPrevious(null)
              setMessage(null)
            }}
          />
        ) : null}
        {text ? <Button small kind="ghost" label={t('common.clear')} onPress={() => setText('')} /> : null}
      </View>

      {message ? (
        <View style={{ marginTop: spacing.md }}>
          <Notice tone={message.tone}>{message.text}</Notice>
        </View>
      ) : null}

      <Section title={t('write.polish')} note={t('write.yourSavedPromptsChange')}>
        {prompts.length === 0 ? <Notice tone="info">{t('write.youHaveNoPolish')}</Notice> : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {prompts.map((prompt) => (
            <Button
              key={prompt.id}
              small
              kind={working === prompt.name ? 'primary' : 'secondary'}
              icon={prompt.builtin === 'voice' ? 'sparkles' : 'wand'}
              label={prompt.name}
              busy={working === prompt.name}
              disabled={working !== null || commandBusy || !text.trim()}
              onPress={() => void polish(prompt.id, text)}
            />
          ))}
        </ScrollView>
        {working ? <Button small kind="ghost" label={t('common.cancel')} onPress={() => abort.current?.abort()} /> : null}
      </Section>

      <Section title={t('write.sayWhatToDo')} note={text.trim() ? t('write.makeItShorterTranslate') : t('write.withNoTextSay')}>
        <Card style={{ alignItems: 'center', padding: spacing.lg }}>
          <MicButton
            phase={commandBusy ? state.phase : 'idle'}
            level={state.level}
            disabled={working !== null || access === 'blocked' || access === 'unavailable' || (dictation.busy && !commandBusy)}
            onStart={() => void startCommand()}
            onStop={() => void dictation.stop()}
          />
          <Text accessibilityLiveRegion="polite" style={[type.footnote, { color: colors.inkSoft, marginTop: spacing.sm }]}>
            {commandBusy ? (recording ? t('write.listeningForYourInstruction') : t('write.workingOnIt')) : t('write.tapAndSpeakYour')}
          </Text>
          {commandBusy ? <Button small kind="ghost" label={t('common.cancel')} onPress={() => void dictation.cancel()} /> : null}
        </Card>
      </Section>

      {!settings.cleanup.enabled ? (
        <Notice tone="warn" action={<Button small label={t('common.settings')} onPress={() => router.push('/providers')} />}>
          {t('write.polishAndCommandsUse')}
        </Notice>
      ) : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chips: { gap: spacing.sm, paddingVertical: spacing.xs },
})
