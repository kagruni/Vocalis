import * as Clipboard from 'expo-clipboard'
import { useCallback, useEffect, useState } from 'react'
import { AccessibilityInfo, AppState, Linking, Share, StyleSheet, Text, View } from 'react-native'
import { CAP_WARNING_MS, MAX_RECORDING_MS, type DictationTarget } from '../lib/dictation'
import { formatDuration } from '../lib/format'
import { microphoneAccess, requestMicrophone, type MicrophoneAccess } from '../lib/microphone'
import { useApp, useDictation } from '../state/AppState'
import { useNotetaker } from '../state/Meetings'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { MicButton } from './MicButton'
import { Button, Card, Notice, type } from './ui'
import { t } from '../i18n'

/** Keeps track of microphone access, refreshing when the user comes back from Settings. */
export function useMicrophoneAccess(): [MicrophoneAccess | null, () => Promise<MicrophoneAccess>] {
  const [access, setAccess] = useState<MicrophoneAccess | null>(null)
  useEffect(() => {
    const refresh = () => void microphoneAccess().then(setAccess)
    refresh()
    const subscription = AppState.addEventListener('change', (state) => state === 'active' && refresh())
    return () => subscription.remove()
  }, [])
  const request = useCallback(async () => {
    const next = await requestMicrophone()
    setAccess(next)
    return next
  }, [])
  return [access, request]
}

/**
 * The mic, what it is doing, and what came out. Used on Home and in onboarding, and with a
 * `target` when recording for the iOS keyboard.
 */
export function DictationPanel({ target }: { target?: DictationTarget } = {}) {
  const { dictation } = useApp()
  const state = useDictation()
  const { colors } = useTheme()
  const [access, request] = useMicrophoneAccess()
  const [copied, setCopied] = useState(false)
  // The phone records one thing at a time: dictation waits while a meeting records.
  const meetingBusy = useNotetaker().status !== 'idle' && state.phase === 'idle'

  const start = useCallback(async () => {
    setCopied(false)
    const granted = access === 'granted' || (access === 'ask' && (await request()) === 'granted')
    if (granted) await dictation.start(target)
  }, [access, request, dictation, target])

  // VoiceOver and TalkBack hear each change of phase once. The status line below ticks with the
  // timer, so it is not a live region (that would be read out every second). Errors are announced
  // by their Notice.
  useEffect(() => {
    const message =
      state.phase === 'listening'
        ? t('dictationPanel.announceListening')
        : state.phase === 'processing'
          ? t('dictationPanel.processing')
          : state.phase === 'done'
            ? t('dictationPanel.announceDone')
            : null
    if (message) AccessibilityInfo.announceForAccessibility(message)
  }, [state.phase])

  const status = (() => {
    switch (state.phase) {
      case 'starting':
        return t('dictationPanel.starting')
      case 'listening':
        return state.elapsedMs >= CAP_WARNING_MS
          ? t('dictationPanel.finishingIn', { duration: formatDuration(MAX_RECORDING_MS - state.elapsedMs) })
          : t('dictationPanel.listening', { duration: formatDuration(state.elapsedMs) })
      case 'processing':
        return t('dictationPanel.processing')
      default:
        return t('dictationPanel.idle')
    }
  })()

  return (
    <View style={{ alignItems: 'center' }}>
      {access === 'blocked' ? (
        <Notice tone="warn" action={<Button small label={t('common.openSettings')} onPress={() => void Linking.openSettings()} />}>
          {t('dictationPanel.undertoneCanTUse')}
        </Notice>
      ) : null}
      {access === 'unavailable' ? (
        <Notice tone="warn">{t('dictationPanel.recordingIsnTAvailable')}</Notice>
      ) : null}
      {meetingBusy ? <Notice tone="info">{t('dictationPanel.aMeetingIsBeing')}</Notice> : null}

      <MicButton
        phase={state.phase}
        level={state.level}
        disabled={access === 'blocked' || access === 'unavailable' || meetingBusy}
        onStart={() => void start()}
        onStop={() => void dictation.stop()}
      />
      <Text style={[type.bodyStrong, { color: state.phase === 'listening' ? colors.bad : colors.inkSoft, marginTop: spacing.sm }]}>
        {status}
      </Text>
      {state.phase === 'listening' || state.phase === 'processing' ? (
        <Button kind="ghost" small label={t('common.cancel')} icon="close" onPress={() => void dictation.cancel()} style={{ marginTop: spacing.sm }} />
      ) : null}

      {state.notice ? (
        <View style={styles.full}>
          <Notice tone="info">{state.notice}</Notice>
        </View>
      ) : null}

      {state.phase === 'error' && state.error ? (
        <View style={styles.full}>
          <Notice tone="bad">{state.error.message}</Notice>
          <View style={styles.actions}>
            {state.error.canRetry ? <Button kind="primary" icon="retry" label={t('common.tryAgain')} onPress={() => void dictation.retryLast()} /> : null}
            <Button label={t('dictationPanel.dismiss')} onPress={() => dictation.dismiss()} />
          </View>
        </View>
      ) : null}

      {state.phase === 'done' && state.result ? (
        <Card style={[styles.full, { padding: spacing.lg }]}>
          <Text style={[type.footnoteStrong, { color: colors.good, marginBottom: spacing.sm }]}>
            {copied ? t('dictationPanel.copiedAgain') : t('dictationPanel.copiedPasteItAnywhere')}
          </Text>
          <Text selectable style={[type.body, { color: colors.ink }]}>
            {state.result.text}
          </Text>
          {state.result.warning ? (
            <View style={{ marginTop: spacing.md }}>
              <Notice tone="warn">{state.result.warning}</Notice>
            </View>
          ) : null}
          <View style={[styles.actions, { marginTop: spacing.md }]}>
            <Button
              small
              icon="copy"
              label={t('common.copy')}
              onPress={() => {
                if (!state.result) return
                void Clipboard.setStringAsync(state.result.text).then(() => setCopied(true))
              }}
            />
            <Button small icon="share" label={t('common.share')} onPress={() => state.result && void Share.share({ message: state.result.text })} />
            <Button small kind="ghost" label={t('common.done')} onPress={() => dictation.dismiss()} />
          </View>
        </Card>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  full: { alignSelf: 'stretch', marginTop: spacing.lg },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
