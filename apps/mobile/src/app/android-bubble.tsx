import { useRouter } from 'expo-router'
import { Text, View } from 'react-native'
import { UndertoneA11y, type BubbleSize, type MicPathId } from '../../modules/undertone-a11y'
import { UndertoneIme } from '../../modules/undertone-ime'
import { Button, Card, ChoiceList, Notice, Row, Screen, Section, Segmented, ToggleRow, type } from '../components/ui'
import { useBubbleStatus, useKeyboardStatus } from '../lib/android/bubble'
import { MIC_PATHS, describeVisibility } from '../lib/android/disclosure'
import { confirm } from '../lib/confirm'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

const SIZES: { value: BubbleSize; label: string }[] = [
  { value: 'small', label: t('androidBubble.small') },
  { value: 'medium', label: t('androidBubble.medium') },
  { value: 'large', label: t('androidBubble.large') },
]

/** Android: the dictation bubble and the Undertone Keyboard. Deep link: undertone://android-bubble */
export default function AndroidBubble() {
  const router = useRouter()
  const { colors } = useTheme()
  const { status, refresh } = useBubbleStatus()
  const keyboard = useKeyboardStatus()

  if (!UndertoneA11y || !status) {
    return (
      <Screen>
        <Notice tone="warn">{t('androidBubble.theBubbleAndKeyboard')}</Notice>
      </Screen>
    )
  }
  const native = UndertoneA11y

  const ready = status.consented && status.serviceEnabled
  const setEnabled = (enabled: boolean) => {
    if (enabled && !status.consented) {
      router.push('/bubble-disclosure')
      return
    }
    native.setEnabled(enabled)
    refresh()
  }

  return (
    <Screen lead={t('androidBubble.dictateIntoAnyApp')}>
      {!status.serviceDeclared ? (
        <Notice tone="info">{t('androidBubble.thisBuildOfUndertone')}</Notice>
      ) : (
        <>
          <Section title={t('androidBubble.bubble')}>
            <Card>
              <ToggleRow
                label={t('common.dictationBubble')}
                detail={status.enabled && status.consented ? describeVisibility(status.visibility) : t('androidBubble.off')}
                value={status.enabled && status.consented}
                onChange={setEnabled}
              />
              <Row
                label={t('androidBubble.accessibilityAccess')}
                detail={
                  status.serviceEnabled
                    ? t('androidBubble.onTurnItOff')
                    : status.consented
                      ? t('androidBubble.offTurnOnUndertone')
                      : t('androidBubble.off')
                }
                onPress={() => (status.consented ? native.openAccessibilitySettings() : router.push('/bubble-disclosure'))}
              />
              <Row label={t('androidBubble.whatTheBubbleCan')} detail={t('androidBubble.readTheDisclosureAgain')} onPress={() => router.push('/bubble-disclosure')} last />
            </Card>
            {status.consented && !status.serviceEnabled ? (
              <View style={{ marginTop: spacing.sm }}>
                <Notice tone="warn" action={<Button small label={t('androidBubble.openSettings')} onPress={() => native.openAccessibilitySettings()} />}>
                  {t('androidBubble.oneMoreStepTurn')}
                </Notice>
              </View>
            ) : null}
          </Section>

          {ready ? (
            <>
              <Section title={t('androidBubble.size')}>
                <Segmented label={t('androidBubble.bubbleSize')} options={SIZES} value={status.size} onChange={(size) => (native.setSize(size), refresh())} />
              </Section>

              <Section title={t('androidBubble.hiddenIn')} note={t('androidBubble.hideTheBubbleIn')}>
                {status.hiddenApps.length === 0 ? (
                  <Text style={[type.footnote, { color: colors.inkFaint }]}>{t('androidBubble.noApps')}</Text>
                ) : (
                  <Card>
                    {status.hiddenApps.map((app, index) => (
                      <Row
                        key={app.packageName}
                        label={app.label}
                        detail={app.packageName}
                        last={index === status.hiddenApps.length - 1}
                        right={<Button small label={t('androidBubble.showAgain')} onPress={() => (native.unhideApp(app.packageName), refresh())} />}
                      />
                    ))}
                  </Card>
                )}
              </Section>

              <Section title={t('androidBubble.notification')} note={t('androidBubble.whileTheBubbleRecords')}>
                <Card>
                  <Row
                    label={t('androidBubble.recordingNotification')}
                    detail={status.notificationsAllowed ? t('androidBubble.allowed') : t('androidBubble.notAllowedTheBubble')}
                    onPress={() => void native.requestNotificationPermissionAsync().then(refresh, () => native.openNotificationSettings())}
                    last
                  />
                </Card>
              </Section>

              <Section
                title={t('common.microphone')}
                note={
                  t('androidBubble.micPathNote') +
                  (status.rememberedMicPath
                    ? t('androidBubble.onThisPhone', { path: MIC_PATHS.find((path) => path.value === status.rememberedMicPath)?.label ?? status.rememberedMicPath })
                    : '')
                }
              >
                <ChoiceList
                  options={MIC_PATHS.map((path) => ({ value: path.value, label: path.label, detail: path.detail }))}
                  value={status.micPath}
                  onChange={(path) => (native.setMicPath(path as 'auto' | MicPathId), refresh())}
                />
              </Section>
            </>
          ) : null}

          {status.consented ? (
            <Section>
              <Button
                kind="danger"
                label={t('androidBubble.withdrawConsent')}
                onPress={() =>
                  confirm(
                    t('androidBubble.stopUsingAccessibility'),
                    t('androidBubble.theBubbleStopsReading'),
                    t('androidBubble.withdraw'),
                    () => {
                      native.withdrawConsent()
                      native.openAccessibilitySettings()
                      refresh()
                    },
                  )
                }
              />
            </Section>
          ) : null}
        </>
      )}

      <Section title={t('common.undertoneKeyboard')} note={t('androidBubble.aKeyboardWithThe')}>
        <Card>
          <Row
            label={t('common.keyboard')}
            detail={
              !keyboard.status
                ? t('androidBubble.notInThisBuild')
                : keyboard.status.selected
                  ? t('androidBubble.onAndInUse')
                  : keyboard.status.enabled
                    ? t('androidBubble.onSwitchToIt')
                    : t('androidBubble.off')
            }
            onPress={UndertoneIme ? () => (keyboard.status?.enabled ? void UndertoneIme?.showPicker() : UndertoneIme?.openSettings()) : undefined}
            last
          />
        </Card>
      </Section>

      <Section title={t('androidBubble.stylesPerApp')}>
        <Card>
          <Row label={t('common.appStyles')} detail={t('androidBubble.chooseWhichStyleEach')} onPress={() => router.push('/app-styles')} last />
        </Card>
      </Section>
    </Screen>
  )
}
