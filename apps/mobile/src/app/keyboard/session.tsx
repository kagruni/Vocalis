import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Linking, Text, View } from 'react-native'
import { UndertoneSession, type SessionStatus } from '../../../modules/undertone-session'
import { useMicrophoneAccess } from '../../components/DictationPanel'
import { useNow } from '../../components/useNow'
import { Button, Card, Notice, Screen, Section, type } from '../../components/ui'
import { formatDuration } from '../../lib/format'
import { useApp } from '../../state/AppState'
import { spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import { t } from '../../i18n'

/**
 * Opened by the keyboard (undertone://keyboard/session) to start a background session, engine B.
 * The session itself was started natively the moment the link arrived and is already recording
 * the dictation; this screen tells the user to swipe back and lets them end the session.
 */
export default function KeyboardSessionScreen() {
  const router = useRouter()
  const { settings } = useApp()
  const { colors } = useTheme()
  const [access, requestAccess] = useMicrophoneAccess()
  const [status, setStatus] = useState<SessionStatus | null>(() => UndertoneSession?.status() ?? null)
  const now = useNow()

  useEffect(() => {
    if (!UndertoneSession) return
    const subscription = UndertoneSession.addListener('onStatus', setStatus)
    setStatus(UndertoneSession.status())
    return () => subscription.remove()
  }, [])

  if (!UndertoneSession) {
    return (
      <Screen lead={t('keyboardSession.backgroundSessionsNeedThe')}>
        <Notice tone="warn">{t('keyboardSession.thisBuildHasNo')}</Notice>
      </Screen>
    )
  }

  const start = async () => {
    if (access !== 'granted' && (await requestAccess()) !== 'granted') return
    try {
      setStatus(await UndertoneSession!.startAsync({ minutes: settings.keyboard.sessionMinutes }))
    } catch {
      setStatus(UndertoneSession!.status())
    }
  }

  const active = status?.active ?? false
  const remaining = status?.expiresAt ? Math.max(0, status.expiresAt - now) : null

  return (
    <Screen lead={active ? t('keyboardSession.undertoneIsReadyTo') : t('keyboardSession.theSessionIsNot')}>
      {active ? (
        <Card style={{ padding: spacing.lg, marginBottom: spacing.lg }}>
          <Text style={[type.title, { color: colors.ink, marginBottom: spacing.sm }]}>
            {status?.phase === 'recording' ? t('keyboardSession.recording', { duration: formatDuration(status.elapsedMs) }) : t('common.ready')}
          </Text>
          <Text style={[type.body, { color: colors.inkSoft }]}>
            {t('keyboardSession.swipeBackToThe')}
          </Text>
          <Text style={[type.footnote, { color: colors.inkFaint, marginTop: spacing.md }]}>
            {remaining === null ? t('keyboardSession.staysReadyUntilYou') : t('keyboardSession.staysReadyFor', { duration: formatDuration(remaining) })}{t('keyboardSession.theMicrophoneIndicatorStays')}
          </Text>
        </Card>
      ) : (
        <View style={{ marginBottom: spacing.lg }}>
          {status?.message ? <Notice tone="warn">{status.message}</Notice> : null}
          {access === 'blocked' ? (
            <Notice tone="warn" action={<Button small label={t('common.openSettings')} onPress={() => void Linking.openSettings()} />}>
              {t('keyboardSession.allowTheMicrophoneFor')}
            </Notice>
          ) : null}
          <Button kind="primary" icon="mic" label={t('keyboardSession.startSession')} onPress={() => void start()} />
        </View>
      )}

      <Section note={t('keyboardSession.aSessionKeepsUndertone')}>
        {active ? <Button kind="danger" icon="stop" label={t('keyboardSession.endSession')} onPress={() => void UndertoneSession!.stopAsync()} /> : null}
        <Button kind="ghost" label={t('keyboardSession.keyboardSettings')} onPress={() => router.replace('/keyboard/setup')} style={{ marginTop: spacing.sm }} />
      </Section>
    </Screen>
  )
}
