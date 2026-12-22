import { useRouter } from 'expo-router'
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { UndertoneA11y } from '../../modules/undertone-a11y'
import { Button, Card, Notice, Screen, type } from '../components/ui'
import { DISCLOSURE, DISCLOSURE_VERSION } from '../lib/android/disclosure'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

/**
 * The prominent disclosure (Google Play's User Data policy for the Accessibility API): shown
 * before the user is sent to turn the service on. Only "Agree" records consent; going back or
 * "No thanks" leaves the service dormant.
 */
export default function BubbleDisclosure() {
  const router = useRouter()
  const { colors } = useTheme()
  const insets = useSafeAreaInsets()
  const [agreed, setAgreed] = useState(false)

  const agree = () => {
    UndertoneA11y?.recordConsent(DISCLOSURE_VERSION)
    setAgreed(true)
  }
  const openSettings = () => {
    UndertoneA11y?.openAccessibilitySettings()
    router.back()
  }

  return (
    <Screen
      footer={
        <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.md, borderTopColor: colors.line, backgroundColor: colors.paper }]}>
          {agreed ? (
            <Button kind="primary" label={t('bubbleDisclosure.openAccessibilitySettings')} onPress={openSettings} />
          ) : (
            <>
              <Button kind="ghost" label={DISCLOSURE.decline} onPress={() => router.back()} />
              <Button kind="primary" label={DISCLOSURE.agree} onPress={agree} />
            </>
          )}
        </View>
      }
    >
      <Text accessibilityRole="header" style={[type.largeTitle, { color: colors.ink, marginBottom: spacing.sm }]}>
        {DISCLOSURE.title}
      </Text>
      <Text style={[type.body, { color: colors.inkSoft, marginBottom: spacing.lg }]}>{DISCLOSURE.lead}</Text>
      <Card style={{ paddingVertical: spacing.sm }}>
        {DISCLOSURE.points.map((point, index) => (
          <View key={point.heading} style={[styles.point, index < DISCLOSURE.points.length - 1 && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth }]}>
            <Text style={[type.footnoteStrong, { color: colors.ink }]}>{point.heading}</Text>
            <Text style={[type.footnote, { color: colors.inkSoft, marginTop: 2 }]}>{point.text}</Text>
          </View>
        ))}
      </Card>
      {agreed ? (
        <View style={{ marginTop: spacing.lg }}>
          <Notice tone="good">{t('bubbleDisclosure.thanks', { nextStep: DISCLOSURE.nextStep })}</Notice>
        </View>
      ) : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  footer: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  point: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
})
