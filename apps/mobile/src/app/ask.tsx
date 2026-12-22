import * as Clipboard from 'expo-clipboard'
import { useLocalSearchParams } from 'expo-router'
import { useMemo, useRef, useState } from 'react'
import { Image, Text, View } from 'react-native'
import { describeError } from '@undertone/core/providers'
import { countWords } from '@undertone/core/text'
import { Button, Card, Field, Notice, Screen, Section, type } from '../components/ui'
import { surfaces } from '../lib/surfaces'
import { answerScreenQuestion, answerTextQuestion } from '../lib/writing'
import { useApp } from '../state/AppState'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

/**
 * "Ask Undertone" from Android's share sheet: a question about a shared picture (a screenshot)
 * or shared text, answered by the cleanup model. The answer is shown, not typed anywhere.
 */
export default function AskScreen() {
  const { shared } = useLocalSearchParams<{ shared?: string }>()
  const { providers, settings, repository, dataChanged } = useApp()
  const { colors } = useTheme()
  const item = useMemo(() => (shared ? surfaces.takeSharedItem(shared) : null), [shared])
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)

  const ask = async () => {
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setBusy(true)
    setError(null)
    setAnswer(null)
    const startedAt = Date.now()
    try {
      const model = providers.languageModel()
      const text = item?.image
        ? await answerScreenQuestion({ question, image: item.image, model, context: { app: null, bundleId: null, textBeforeCursor: null }, signal: controller.signal })
        : await answerTextQuestion({ question, text: item?.text ?? '', model, signal: controller.signal })
      if (controller.signal.aborted) return
      setAnswer(text)
      const keep = settings.history.enabled
      await repository.addHistory({
        createdAt: startedAt,
        mode: 'lens',
        rawText: keep ? question.trim() : '',
        text: keep ? text : '',
        app: null,
        bundleId: null,
        durationMs: Date.now() - startedAt,
        wordCount: countWords(text),
        language: null,
        status: 'shown',
        warning: null,
      })
      dataChanged()
    } catch (failure) {
      if (!controller.signal.aborted) setError(describeError(failure))
    } finally {
      if (abort.current === controller) abort.current = null
      setBusy(false)
    }
  }

  if (!item || (!item.image && !item.text?.trim())) {
    return (
      <Screen lead={t('ask.shareAScreenshotOr')}>
        <Notice tone="info">{shared ? t('ask.whatWasSharedIs') : t('ask.nothingWasShared')}</Notice>
      </Screen>
    )
  }

  return (
    <Screen lead={t('ask.askAnythingAboutWhat')}>
      <Card style={{ padding: spacing.md }}>
        {item.imageUri ? (
          <Image source={{ uri: item.imageUri }} resizeMode="contain" style={{ width: '100%', height: 240 }} accessibilityLabel={t('ask.theSharedPicture')} />
        ) : (
          <Text numberOfLines={12} style={[type.body, { color: colors.ink }]}>
            {item.text}
          </Text>
        )}
      </Card>
      <Section>
        <Field
          label={t('ask.yourQuestion')}
          value={question}
          onChangeText={setQuestion}
          placeholder={t('ask.whatDoesThisSay')}
          multiline
          returnKeyType="send"
        />
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <Button kind="primary" icon="question" label={t('common.ask')} busy={busy} disabled={busy || !question.trim()} onPress={() => void ask()} />
          {busy ? <Button kind="ghost" label={t('common.cancel')} onPress={() => abort.current?.abort()} /> : null}
        </View>
      </Section>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {answer ? (
        <Card style={{ padding: spacing.lg }}>
          <Text selectable style={[type.body, { color: colors.ink }]}>
            {answer}
          </Text>
          <Button small icon="copy" label={t('common.copy')} style={{ alignSelf: 'flex-start', marginTop: spacing.md }} onPress={() => void Clipboard.setStringAsync(answer)} />
        </Card>
      ) : null}
    </Screen>
  )
}
