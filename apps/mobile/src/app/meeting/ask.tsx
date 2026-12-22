import { describeError } from '@undertone/core/providers'
import type { ChatMessage } from '@undertone/core/types'
import * as Clipboard from 'expo-clipboard'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { Button, Field, Notice, Screen, type } from '../../components/ui'
import { confirm } from '../../lib/confirm'
import { askQuestion, LIBRARY_THREAD, meetingThread } from '../../lib/meetings/chat'
import { useApp, useData } from '../../state/AppState'
import { radius, spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import { t } from '../../i18n'

const STARTERS = {
  one: [t('meetingAsk.starterDecided'), t('meetingAsk.starterFollowUp'), t('meetingAsk.starterOwe')],
  all: [t('meetingAsk.starterPromised'), t('meetingAsk.starterBudget'), t('meetingAsk.starterOpen')],
}

/**
 * Ask: questions about one meeting (`?meeting=<id>`: its notes and whole transcript) or about all
 * of them (the notes of the meetings that match best). Answered by the cleanup model; the
 * conversation is kept with the meeting.
 */
export default function AskMeetings() {
  const { meeting: meetingId } = useLocalSearchParams<{ meeting?: string }>()
  const router = useRouter()
  const { repository, providers, dataChanged } = useApp()
  const { colors } = useTheme()
  const threadId = meetingId ? meetingThread(meetingId) : LIBRARY_THREAD
  const { data: messages, reload } = useData((store) => store.meetings.listChat(threadId), [threadId])
  const { data: meeting } = useData((store) => (meetingId ? store.meetings.getMeeting(meetingId) : Promise.resolve(null)), [meetingId])
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const model = providers.languageModel()

  const ask = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || asking) return
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setAsking(trimmed)
    setQuestion('')
    setError(null)
    try {
      await askQuestion(threadId, trimmed, { store: repository.meetings, languageModel: () => providers.languageModel(), signal: controller.signal })
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(describeError(failure))
        setQuestion(trimmed)
      }
    } finally {
      if (abort.current === controller) abort.current = null
      setAsking(null)
      reload()
      dataChanged()
    }
  }

  const clear = () =>
    confirm(t('meetingAsk.clearThisConversation'), t('meetingAsk.theQuestionsAndAnswers'), t('common.clear'), () => {
      void repository.meetings.clearChat(threadId).then(() => reload())
    })

  const shown: ChatMessage[] = messages ?? []
  const starters = meetingId ? STARTERS.one : STARTERS.all
  return (
    <Screen
      lead={
        meetingId
          ? meeting
            ? t('meetingAsk.askAboutTitled', { title: meeting.title })
            : t('meetingAsk.askAboutThis')
          : t('meetingAsk.askAcrossYourMeetings')
      }
    >
      <Stack.Screen
        options={{
          title: meetingId ? t('meetingAsk.askThisMeeting') : t('meetingAsk.askYourMeetings'),
          headerRight: () => (shown.length > 0 ? <Button small kind="ghost" label={t('common.clear')} onPress={clear} /> : null),
        }}
      />
      {!model ? (
        <Notice tone="warn" action={<Button small label={t('common.settings')} onPress={() => router.push('/providers')} />}>
          {t('meetingAsk.askingQuestionsNeedsThe')}
        </Notice>
      ) : null}

      <View style={{ gap: spacing.md, marginBottom: spacing.lg }}>
        {shown.map((message) => (
          <Bubble key={message.id} message={message} />
        ))}
        {asking ? (
          <>
            <Bubble message={{ id: 'asking', threadId, role: 'user', content: asking, createdAt: 0 }} />
            <View style={[styles.bubble, styles.answer, { backgroundColor: colors.surface, borderColor: colors.line }]}>
              <ActivityIndicator color={colors.accent} />
            </View>
          </>
        ) : null}
      </View>

      {shown.length === 0 && !asking ? (
        <View style={styles.starters}>
          {starters.map((starter) => (
            <Pressable key={starter} disabled={!model} onPress={() => void ask(starter)} accessibilityRole="button" hitSlop={4} style={[styles.starter, { backgroundColor: colors.sunken }]}>
              <Text style={[type.footnoteStrong, { color: model ? colors.ink : colors.inkFaint }]}>{starter}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}

      <Field
        placeholder={meetingId ? t('meetingAsk.askAboutThisMeeting') : t('meetingAsk.askAboutYourMeetings')}
        value={question}
        onChangeText={setQuestion}
        multiline
        editable={!!model}
        returnKeyType="send"
        submitBehavior="submit"
        onSubmitEditing={() => void ask(question)}
      />
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <Button kind="primary" icon="question" label={t('common.ask')} busy={!!asking} disabled={!model || !question.trim()} onPress={() => void ask(question)} />
        {asking ? <Button kind="ghost" label={t('common.cancel')} onPress={() => abort.current?.abort()} /> : null}
      </View>
    </Screen>
  )
}

function Bubble({ message }: { message: ChatMessage }) {
  const { colors } = useTheme()
  const mine = message.role === 'user'
  return (
    <View
      style={[
        styles.bubble,
        mine ? styles.question : styles.answer,
        { backgroundColor: mine ? colors.accentSoft : colors.surface, borderColor: mine ? colors.accentSoft : colors.line },
      ]}
    >
      <Text selectable style={[type.body, { color: colors.ink }]}>
        {message.content}
      </Text>
      {!mine ? (
        <Pressable onPress={() => void Clipboard.setStringAsync(message.content)} accessibilityRole="button" accessibilityLabel={t('meetingAsk.copyTheAnswer')} hitSlop={13} style={{ alignSelf: 'flex-start', marginTop: spacing.xs }}>
          <Text style={[type.footnote, { color: colors.inkFaint }]}>{t('common.copy')}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  bubble: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, padding: spacing.md, maxWidth: '92%' },
  question: { alignSelf: 'flex-end' },
  answer: { alignSelf: 'flex-start' },
  starters: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.lg },
  starter: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, minHeight: 36, justifyContent: 'center', borderRadius: radius.pill },
})
