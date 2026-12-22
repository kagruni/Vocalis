import Constants from 'expo-constants'
import { Platform } from 'react-native'
import { useRouter } from 'expo-router'
import { CLAUDE_MODELS, LANGUAGES, TRANSCRIPTION_PRESETS } from '@undertone/core/defaults'
import { Card, ChoiceList, Row, Screen, Section, Segmented, ToggleRow } from '../../components/ui'
import { confirm } from '../../lib/confirm'
import { bubbleAvailable } from '../../lib/android/bubble'
import { RETENTION_CHOICES, type Appearance, type KeyboardEngine } from '../../lib/settings'
import { useApp } from '../../state/AppState'
import { t } from '../../i18n'

const APPEARANCES: { value: Appearance; label: string }[] = [
  { value: 'system', label: t('settings.automatic') },
  { value: 'light', label: t('settings.light') },
  { value: 'dark', label: t('settings.dark') },
]

export default function Settings() {
  const router = useRouter()
  const { settings, updateSettings, keys, repository, dataChanged } = useApp()
  const { transcription, cleanup } = settings

  const speech = `${transcription.provider === 'custom' ? t('settings.customServer') : TRANSCRIPTION_PRESETS[transcription.provider].label} · ${transcription.model}${
    !keys.transcription && transcription.provider !== 'custom' ? t('settings.noKeyYet') : ''
  }`
  const cleanupSummary = !cleanup.enabled
    ? t('settings.cleanupOff')
    : cleanup.provider === 'anthropic'
      ? `${CLAUDE_MODELS.find((model) => model.id === cleanup.model)?.label ?? cleanup.model}${keys.cleanup ? '' : t('settings.noKeyYet')}`
      : cleanup.model
  const language = LANGUAGES.find((item) => item.code === settings.language)?.label ?? settings.language
  const translate = LANGUAGES.find((item) => item.code === settings.translateTo)?.label

  return (
    <Screen topInset title={t('common.settings')}>
      <Section title={t('settings.models')}>
        <Card>
          <Row icon="key" label={t('common.speechToText')} detail={speech} onPress={() => router.push('/providers')} />
          <Row icon="style" label={t('common.cleanup')} detail={cleanupSummary} onPress={() => router.push('/providers')} last />
        </Card>
      </Section>

      {Platform.OS === 'ios' ? (
        <Section title={t('common.keyboard')} note={t('settings.dictateIntoAnyApp')}>
          <Card>
            <Row icon="mic" label={t('common.undertoneKeyboard')} detail={keyboardSummary(settings.keyboard.engine)} onPress={() => router.push('/keyboard/setup')} last />
          </Card>
        </Section>
      ) : null}

      <Section title={t('common.language')}>
        <Card>
          <Row label={t('common.language')} detail={translate ? t('settings.alwaysWritingIn', { language, translate }) : language} onPress={() => router.push('/language')} last />
        </Card>
      </Section>

      <Section title={t('settings.dictation')}>
        <Card>
          <ToggleRow
            label={t('settings.addASpaceAfter')}
            detail={t('settings.helpsWhenYouPaste')}
            value={settings.trailingSpace}
            onChange={(trailingSpace) => updateSettings({ trailingSpace })}
          />
          <ToggleRow label={t('common.haptics')} detail={t('settings.aTapWhenRecording')} value={settings.feedback.haptics} onChange={(haptics) => updateSettings({ feedback: { haptics } })} last />
        </Card>
      </Section>

      <Section title={t('common.meetings')}>
        <Card>
          <Row icon="meeting" label={t('common.meetings')} detail={settings.meetings.calendar ? t('settings.filedUnderCalendarEvents') : t('settings.calendarOff')} onPress={() => router.push('/meeting-settings')} last />
        </Card>
      </Section>

      {bubbleAvailable ? (
        <Section title={t('settings.otherApps')}>
          <Card>
            <Row label={t('common.bubbleAndKeyboard')} detail={t('settings.dictateIntoAnyApp2')} onPress={() => router.push('/android-bubble')} last />
          </Card>
        </Section>
      ) : null}

      <Section title={t('settings.appearance')}>
        <Segmented label={t('settings.appearance')} options={APPEARANCES} value={settings.appearance} onChange={(appearance) => updateSettings({ appearance })} />
      </Section>

      <Section title={t('settings.privacy')} note={t('settings.audioGoesOnlyTo')}>
        <Card style={{ marginBottom: 12 }}>
          <ToggleRow
            label={t('settings.keepHistoryOnThis')}
            detail={settings.history.enabled ? t('settings.dictationsAreSavedSo') : t('settings.offOnlyWordCounts')}
            value={settings.history.enabled}
            onChange={(enabled) => {
              if (enabled) {
                updateSettings({ history: { enabled } })
                return
              }
              confirm(
                t('settings.stopKeepingHistory'),
                t('settings.theTextOfEvery'),
                t('settings.deleteText'),
                () => {
                  updateSettings({ history: { enabled } })
                  void repository.forgetHistoryText().then(dataChanged)
                },
              )
            }}
            last
          />
        </Card>
        {settings.history.enabled ? (
          <ChoiceList
            options={RETENTION_CHOICES.map((choice) => ({ value: choice.days, label: choice.days === null ? t('settings.keepForever') : t('settings.keepFor', { label: choice.label }) }))}
            value={settings.history.retentionDays}
            onChange={(retentionDays) => {
              updateSettings({ history: { retentionDays } })
              void repository.pruneHistory(retentionDays).then(dataChanged)
            }}
          />
        ) : null}
      </Section>

      <Section title={t('settings.about')}>
        <Card>
          <Row label={t('settings.version')} detail={Constants.expoConfig?.version ?? 'unknown'} />
          <Row label={t('settings.runSetupAgain')} onPress={() => updateSettings({ onboardingCompleted: false })} last />
        </Card>
      </Section>
    </Screen>
  )
}

function keyboardSummary(engine: KeyboardEngine): string {
  switch (engine) {
    case 'inKeyboard':
      return t('settings.recordsInTheKeyboard')
    case 'session':
      return t('settings.recordsInASession')
    case 'app':
      return t('settings.opensTheAppToRecord')
    default:
      return t('settings.setupRecordingAndTyping')
  }
}
