import { useRouter } from 'expo-router'
import { Text, View } from 'react-native'
import { UndertoneA11y } from '../../modules/undertone-a11y'
import { UndertoneIme } from '../../modules/undertone-ime'
import { useBubbleStatus, useKeyboardStatus } from '../lib/android/bubble'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { Button, Card, Notice, type } from './ui'
import { t } from '../i18n'

/**
 * Onboarding on Android: the two ways to dictate into other apps. The bubble goes through the
 * prominent disclosure first; the keyboard needs no accessibility access. Either can be skipped.
 */
export function AndroidSetup() {
  const router = useRouter()
  const { colors } = useTheme()
  const { status: bubble } = useBubbleStatus()
  const { status: keyboard } = useKeyboardStatus()

  const bubbleReady = !!bubble?.consented && !!bubble.serviceEnabled
  return (
    <View style={{ gap: spacing.lg }}>
      {bubble?.serviceDeclared ? (
        <Card style={{ padding: spacing.md, gap: spacing.sm }}>
          <Text style={[type.bodyStrong, { color: colors.ink }]}>{t('common.dictationBubble')}</Text>
          <Text style={[type.footnote, { color: colors.inkSoft }]}>
            {t('androidSetup.aSmallMicrophoneAppears')}
          </Text>
          {bubbleReady ? (
            <Notice tone="good">{t('androidSetup.theBubbleIsOn')}</Notice>
          ) : (
            <Button
              kind="primary"
              label={bubble.consented ? t('androidSetup.turnOnInAccessibility') : t('androidSetup.setUpTheBubble')}
              onPress={() => (bubble.consented ? UndertoneA11y?.openAccessibilitySettings() : router.push('/bubble-disclosure'))}
            />
          )}
        </Card>
      ) : null}

      <Card style={{ padding: spacing.md, gap: spacing.sm }}>
        <Text style={[type.bodyStrong, { color: colors.ink }]}>{t('common.undertoneKeyboard')}</Text>
        <Text style={[type.footnote, { color: colors.inkSoft }]}>
          {t('androidSetup.aKeyboardWithA')}
        </Text>
        {!UndertoneIme ? null : keyboard?.selected ? (
          <Notice tone="good">{t('androidSetup.theUndertoneKeyboardIs')}</Notice>
        ) : keyboard?.enabled ? (
          <Button label={t('androidSetup.switchToTheUndertone')} onPress={() => void UndertoneIme?.showPicker()} />
        ) : (
          <Button label={t('androidSetup.turnOnInKeyboard')} onPress={() => UndertoneIme?.openSettings()} />
        )}
      </Card>
    </View>
  )
}
