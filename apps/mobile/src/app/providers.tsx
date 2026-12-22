import { CleanupProviderForm, SpeechProviderForm } from '../components/ProviderForms'
import { Screen, Section } from '../components/ui'
import { t } from '../i18n'

export default function Providers() {
  return (
    <Screen lead={t('providers.undertoneSendsAudioAnd')}>
      <Section title={t('common.speechToText')} note={t('providers.turnsYourVoiceInto')}>
        <SpeechProviderForm />
      </Section>
      <Section title={t('common.cleanup')} note={t('providers.turnsThoseWordsInto')}>
        <CleanupProviderForm />
      </Section>
    </Screen>
  )
}
