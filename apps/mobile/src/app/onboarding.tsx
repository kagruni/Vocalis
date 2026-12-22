import { useState } from 'react'
import { Linking, Platform, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AndroidSetup } from '../components/AndroidSetup'
import { DictationPanel, useMicrophoneAccess } from '../components/DictationPanel'
import { Icon } from '../components/Icon'
import { KeyboardSetupSteps, useKeyboardSetup } from '../components/KeyboardSetup'
import { CleanupProviderForm, SpeechProviderForm } from '../components/ProviderForms'
import { Button, Notice, Screen, type } from '../components/ui'
import { bubbleAvailable } from '../lib/android/bubble'
import { useApp } from '../state/AppState'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

type Step = 'welcome' | 'microphone' | 'keyboard' | 'android' | 'speech' | 'cleanup' | 'try'
/**
 * After the microphone, iOS adds the keyboard step and Android the bubble and keyboard step
 * (when this build includes the bubble).
 */
const STEPS: readonly Step[] = [
  'welcome',
  'microphone',
  ...(Platform.OS === 'ios' ? (['keyboard'] as const) : []),
  ...(bubbleAvailable ? (['android'] as const) : []),
  'speech',
  'cleanup',
  'try',
]

export default function Onboarding() {
  const [step, setStep] = useState<Step>('welcome')
  const { updateSettings, keys, settings } = useApp()
  const index = STEPS.indexOf(step)
  const next = () => {
    const following = STEPS[index + 1]
    if (following) setStep(following)
    else updateSettings({ onboardingCompleted: true })
  }
  const back = index > 0 ? () => setStep(STEPS[index - 1] ?? 'welcome') : undefined
  const speechReady = !!keys.transcription || settings.transcription.provider === 'custom'

  switch (step) {
    case 'welcome':
      return (
        <Page step={index} title={t('onboarding.speakAndGetFinished')} next={next} nextLabel={t('onboarding.getStarted')}>
          <Point icon="mic" text={t('onboarding.tapTheMicrophoneAnd')} />
          <Point icon="style" text={t('onboarding.undertoneRemovesTheUms')} />
          <Point icon="copy" text={t('onboarding.theResultIsCopied')} />
          <Point icon="lock" text={t('onboarding.youBringYourOwn')} />
        </Page>
      )
    case 'microphone':
      return <MicrophoneStep step={index} next={next} back={back} />
    case 'keyboard':
      return <KeyboardStep step={index} next={next} back={back} />
    case 'android':
      return (
        <Page
          step={index}
          title={t('onboarding.dictateInOtherApps')}
          lead={t('onboarding.pickOneOrBoth')}
          next={next}
          back={back}
        >
          <AndroidSetup />
        </Page>
      )
    case 'speech':
      return (
        <Page
          step={index}
          title={t('common.speechToText')}
          lead={t('onboarding.pickTheServiceThat')}
          next={next}
          nextDisabled={!speechReady}
          back={back}
        >
          <SpeechProviderForm />
        </Page>
      )
    case 'cleanup':
      return (
        <Page
          step={index}
          title={t('onboarding.cleanupModel')}
          lead={t('onboarding.optionalButRecommendedA')}
          next={next}
          back={back}
        >
          <CleanupProviderForm />
        </Page>
      )
    case 'try':
      return (
        <Page step={index} title={t('onboarding.tryIt')} lead={t('onboarding.sayASentenceOr')} next={next} nextLabel={t('common.finish')} back={back}>
          <DictationPanel />
        </Page>
      )
  }
}

function MicrophoneStep({ step, next, back }: { step: number; next(): void; back?: () => void }) {
  const [access, request] = useMicrophoneAccess()
  return (
    <Page
      step={step}
      title={t('common.microphone')}
      lead={t('onboarding.microphoneLead') + (Platform.OS === 'ios' ? t('onboarding.microphoneLeadIos') : '')}
      next={access === 'granted' || access === 'unavailable' ? next : () => void request().then((result) => result === 'granted' && next())}
      nextLabel={access === 'granted' || access === 'unavailable' ? t('onboarding.continue') : t('onboarding.allowMicrophone')}
      secondary={access !== 'granted' ? { label: t('onboarding.notNow'), onPress: next } : undefined}
      back={back}
    >
      {access === 'granted' ? <Notice tone="good">{t('onboarding.microphoneAccessIsOn')}</Notice> : null}
      {access === 'blocked' ? (
        <Notice tone="warn" action={<Button small label={t('common.openSettings')} onPress={() => void Linking.openSettings()} />}>
          {t('onboarding.microphoneAccessWasTurned')}
        </Notice>
      ) : null}
      {access === 'unavailable' ? <Notice tone="warn">{t('onboarding.thisBuildCanT')}</Notice> : null}
    </Page>
  )
}

function KeyboardStep({ step, next, back }: { step: number; next(): void; back?: () => void }) {
  const { state, speech, requestSpeech } = useKeyboardSetup()
  return (
    <Page
      step={step}
      title={t('onboarding.theUndertoneKeyboard')}
      lead={t('onboarding.dictateIntoAnyApp')}
      next={next}
      nextLabel={state.fullAccess ? t('onboarding.continue') : t('onboarding.later')}
      back={back}
    >
      <KeyboardSetupSteps state={state} speech={speech} onRequestSpeech={() => void requestSpeech()} />
    </Page>
  )
}

function Page({
  step,
  title,
  lead,
  children,
  next,
  nextLabel = t('onboarding.continue'),
  nextDisabled,
  back,
  secondary,
}: {
  step: number
  title: string
  lead?: string
  children: React.ReactNode
  next(): void
  nextLabel?: string
  nextDisabled?: boolean
  back?: () => void
  secondary?: { label: string; onPress(): void }
}) {
  const { colors } = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <Screen
      topInset
      footer={
        <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.md, borderTopColor: colors.line, backgroundColor: colors.paper }]}>
          <View style={styles.footerInner}>
            {back ? <Button kind="ghost" label={t('onboarding.back')} onPress={back} /> : <View />}
            <View style={{ flexDirection: 'row', gap: spacing.sm }}>
              {secondary ? <Button label={secondary.label} onPress={secondary.onPress} /> : null}
              <Button kind="primary" label={nextLabel} onPress={next} disabled={nextDisabled} />
            </View>
          </View>
        </View>
      }
    >
      <View style={styles.dots} accessibilityLabel={t('onboarding.stepOf', { step: step + 1, total: STEPS.length })}>
        {STEPS.map((name, index) => (
          <View key={name} style={[styles.dot, { backgroundColor: index <= step ? colors.accent : colors.control }]} />
        ))}
      </View>
      <Text accessibilityRole="header" style={[type.largeTitle, { color: colors.ink, marginBottom: spacing.sm }]}>
        {title}
      </Text>
      {lead ? <Text style={[type.body, { color: colors.inkSoft, marginBottom: spacing.xl }]}>{lead}</Text> : <View style={{ height: spacing.lg }} />}
      {children}
    </Screen>
  )
}

function Point({ icon, text }: { icon: React.ComponentProps<typeof Icon>['name']; text: string }) {
  const { colors } = useTheme()
  return (
    <View style={styles.point}>
      <View style={[styles.pointIcon, { backgroundColor: colors.accentSoft }]}>
        <Icon name={icon} size={18} color={colors.accent} />
      </View>
      <Text style={[type.body, { color: colors.ink, flex: 1 }]}>{text}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  dots: { flexDirection: 'row', gap: 6, marginBottom: spacing.xl },
  dot: { height: 4, flex: 1, borderRadius: 2 },
  point: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start', marginBottom: spacing.lg },
  pointIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md, paddingHorizontal: spacing.lg },
  footerInner: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', width: '100%', maxWidth: 720, alignSelf: 'center' },
})
