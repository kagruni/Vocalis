import { Text } from 'react-native'
import { CATEGORY_LABELS } from '@undertone/core/defaults'
import type { AppCategory } from '@undertone/core/types'
import { KeyboardSetupSteps, useKeyboardSetup } from '../../components/KeyboardSetup'
import { Card, ChoiceList, Notice, Screen, Section, ToggleRow, type } from '../../components/ui'
import { inKeyboardCaptureAllowed } from '../../lib/keyboard/useKeyboardBridge'
import { SESSION_LENGTH_CHOICES, type KeyboardEngine } from '../../lib/settings'
import { useApp } from '../../state/AppState'
import { spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import { t } from '../../i18n'

const CATEGORIES = Object.keys(CATEGORY_LABELS) as AppCategory[]

/**
 * Settings → Keyboard, also opened by the keyboard's "Open Undertone" button
 * (undertone://keyboard/setup): setup status, how the keyboard records, and its preferences.
 */
export default function KeyboardSetupScreen() {
  const { settings, updateSettings } = useApp()
  const { colors } = useTheme()
  const { state, speech, requestSpeech } = useKeyboardSetup()
  const keyboard = settings.keyboard
  const engineA = inKeyboardCaptureAllowed()

  const engines: { value: KeyboardEngine; label: string; detail: string }[] = [
    {
      value: 'auto',
      label: t('keyboardSetup.automaticRecommended'),
      detail: engineA
        ? t('keyboardSetup.triesRecordingInThe')
        : t('keyboardSetup.triesABackgroundSession'),
    },
    ...(engineA
      ? [{ value: 'inKeyboard' as const, label: t('keyboardSetup.inTheKeyboard'), detail: t('keyboardSetup.recordsRightInThe') }]
      : []),
    {
      value: 'session',
      label: t('keyboardSetup.backgroundSession'),
      detail: t('keyboardSetup.theFirstDictationOpens'),
    },
    {
      value: 'app',
      label: t('keyboardSetup.openTheAppEvery'),
      detail: t('keyboardSetup.eachDictationOpensUndertone'),
    },
  ]

  return (
    <Screen lead={t('keyboardSetup.dictateIntoAnyApp')}>
      <Section title={t('keyboardSetup.setUp')}>
        <KeyboardSetupSteps state={state} speech={speech} onRequestSpeech={() => void requestSpeech()} />
      </Section>

      <Section
        title={t('keyboardSetup.howTheKeyboardRecords')}
        note={t('keyboardSetup.iosDoesnTLet')}
      >
        <ChoiceList
          options={engines.map(({ value, label, detail }) => ({ value, label, detail }))}
          value={engineA || keyboard.engine !== 'inKeyboard' ? keyboard.engine : 'auto'}
          onChange={(engine) => updateSettings({ keyboard: { engine } })}
        />
        {state.lastEngine || state.lastProblem ? (
          <Card style={{ marginTop: spacing.md, padding: spacing.md }}>
            {state.lastEngine ? <Text style={[type.footnote, { color: colors.inkSoft }]}>{t('keyboardSetup.lastWorked', { lastEngine: state.lastEngine })}</Text> : null}
            {state.lastProblem ? <Text style={[type.footnote, { color: colors.inkSoft }]}>{t('keyboardSetup.lastProblem', { lastProblem: state.lastProblem })}</Text> : null}
          </Card>
        ) : null}
      </Section>

      <Section title={t('keyboardSetup.backgroundSession')} note={t('keyboardSetup.onlyUsedByThe')}>
        <ChoiceList
          options={SESSION_LENGTH_CHOICES.map((choice) => ({ value: choice.minutes, label: t('keyboardSetup.keepReadyFor', { label: choice.label }) }))}
          value={keyboard.sessionMinutes}
          onChange={(sessionMinutes) => updateSettings({ keyboard: { sessionMinutes } })}
        />
      </Section>

      <Section
        title={t('keyboardSetup.plainTextFields')}
        note={t('keyboardSetup.theKeyboardCanT')}
      >
        <ChoiceList
          options={CATEGORIES.map((category) => ({ value: category, label: CATEGORY_LABELS[category].label }))}
          value={keyboard.defaultCategory}
          onChange={(defaultCategory) => updateSettings({ keyboard: { defaultCategory } })}
        />
      </Section>

      <Section title={t('keyboardSetup.typing')}>
        <Card>
          <ToggleRow label={t('keyboardSetup.keyClicks')} value={keyboard.sounds} onChange={(sounds) => updateSettings({ keyboard: { sounds } })} />
          <ToggleRow label={t('common.haptics')} detail={t('keyboardSetup.needsFullAccess')} value={keyboard.haptics} onChange={(haptics) => updateSettings({ keyboard: { haptics } })} />
          <ToggleRow label={t('keyboardSetup.autoCapitalization')} value={keyboard.autoCapitalize} onChange={(autoCapitalize) => updateSettings({ keyboard: { autoCapitalize } })} />
          <ToggleRow
            label={t('keyboardSetup.shortcut')}
            detail={t('keyboardSetup.twoSpacesTypeA')}
            value={keyboard.doubleSpacePeriod}
            onChange={(doubleSpacePeriod) => updateSettings({ keyboard: { doubleSpacePeriod } })}
            last
          />
        </Card>
      </Section>

      <Section title={t('keyboardSetup.limits')}>
        <Notice tone="info">
          {t('keyboardSetup.aKeyboardDictationStops')}
        </Notice>
      </Section>
    </Screen>
  )
}
