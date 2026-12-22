import { useCallback, useEffect, useState } from 'react'
import { AppState, Linking, StyleSheet, Text, View } from 'react-native'
import { UndertoneSession, type SpeechPermission } from '../../modules/undertone-session'
import { keyboardBridge } from '../lib/keyboard/bridge'
import { keyboardSetupState, type KeyboardSetupState } from '../lib/keyboard/status'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { Icon } from './Icon'
import { Button, Card, Notice, type } from './ui'
import { t } from '../i18n'

/** What the keyboard and iOS report about setup, refreshed whenever the app comes back. */
export function useKeyboardSetup(): { state: KeyboardSetupState; speech: SpeechPermission | null; requestSpeech(): Promise<void> } {
  const read = useCallback(() => keyboardSetupState(keyboardBridge.readStatus()), [])
  const [state, setState] = useState(read)
  const [speech, setSpeech] = useState<SpeechPermission | null>(() => UndertoneSession?.speechPermission() ?? null)

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return
      setState(read())
      setSpeech(UndertoneSession?.speechPermission() ?? null)
    })
    return () => subscription.remove()
  }, [read])

  const requestSpeech = useCallback(async () => {
    if (!UndertoneSession) return
    setSpeech(await UndertoneSession.requestSpeechPermissionAsync())
  }, [])

  return { state, speech, requestSpeech }
}

/**
 * The steps to add the keyboard and allow Full Access, with an honest account of what Full
 * Access is for. Used in onboarding and on the Keyboard screen.
 */
export function KeyboardSetupSteps({ state, speech, onRequestSpeech }: { state: KeyboardSetupState; speech: SpeechPermission | null; onRequestSpeech(): void }) {
  return (
    <View>
      <Card style={{ marginBottom: spacing.lg }}>
        <Step
          done={state.added === true}
          title={t('keyboardSetup.addTheUndertoneKeyboard')}
          detail={t('keyboardSetup.openSettingsTapKeyboards')}
        />
        <Step
          done={state.fullAccess}
          title={t('keyboardSetup.allowFullAccess')}
          detail={t('keyboardSetup.neededForDictationIt')}
        />
        <Step
          done={state.fullAccess}
          title={t('keyboardSetup.switchToIt')}
          detail={t('keyboardSetup.inAnyAppHold')}
          last
        />
      </Card>
      <Button kind="primary" icon="settings" label={t('common.openSettings')} onPress={() => void Linking.openSettings()} style={{ marginBottom: spacing.lg }} />
      {speech && speech !== 'granted' ? (
        <Notice
          tone="info"
          action={speech === 'undetermined' ? <Button small label={t('keyboardSetup.allow')} onPress={onRequestSpeech} /> : <Button small label={t('common.settings')} onPress={() => void Linking.openSettings()} />}
        >
          {t('keyboardSetup.optionalAllowSpeechRecognition')}
        </Notice>
      ) : null}
    </View>
  )
}

function Step({ done, title, detail, last }: { done: boolean; title: string; detail: string; last?: boolean }) {
  const { colors } = useTheme()
  return (
    <View
      style={[styles.step, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line }]}
      accessible
      accessibilityLabel={t(done ? 'keyboardSetup.stepDone' : 'keyboardSetup.stepNotDone', { title, detail })}
    >
      <View style={[styles.mark, { backgroundColor: done ? colors.accent : colors.control }]}>
        {done ? <Icon name="check" size={14} color={colors.accentInk} /> : null}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[type.bodyStrong, { color: colors.ink }]}>{title}</Text>
        <Text style={[type.footnote, { color: colors.inkSoft, marginTop: 2 }]}>{detail}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  step: { flexDirection: 'row', gap: spacing.md, paddingVertical: spacing.md, paddingHorizontal: spacing.md },
  mark: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
})
