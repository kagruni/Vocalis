import { LANGUAGES } from '@undertone/core/defaults'
import { ChoiceList, Screen, Section } from '../components/ui'
import { useApp } from '../state/AppState'
import { t } from '../i18n'

export default function Language() {
  const { settings, updateSettings } = useApp()
  return (
    <Screen>
      <Section title={t('language.iSpeak')} note={t('language.namingYourLanguageHelps')}>
        <ChoiceList
          options={LANGUAGES.map((language) => ({ value: language.code, label: language.label }))}
          value={settings.language}
          onChange={(language) => updateSettings({ language })}
        />
      </Section>
      <Section title={t('language.alwaysWriteIn')} note={t('language.translateEverythingYouSay')}>
        <ChoiceList
          options={[
            { value: null, label: t('language.theLanguageISpoke') },
            ...LANGUAGES.filter((language) => language.code !== 'auto').map((language) => ({ value: language.code, label: language.label })),
          ]}
          value={settings.translateTo}
          onChange={(translateTo) => updateSettings({ translateTo })}
        />
      </Section>
    </Screen>
  )
}
