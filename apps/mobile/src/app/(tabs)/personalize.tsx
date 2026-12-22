import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { CATEGORY_LABELS, STYLE_LABELS } from '@undertone/core/defaults'
import { Card, Field, Row, Screen, Section } from '../../components/ui'
import { useApp, useData } from '../../state/AppState'
import { plural, t } from '../../i18n'

export default function Personalize() {
  const router = useRouter()
  const { settings, updateSettings } = useApp()
  const { data: dictionary } = useData((repository) => repository.listDictionary())
  const { data: snippets } = useData((repository) => repository.listSnippets())
  const [name, setName] = useState(settings.userName)
  useEffect(() => setName(settings.userName), [settings.userName])

  const styleSummary = t('personalize.styleFor', { style: STYLE_LABELS[settings.styles[settings.appDictationCategory]].label, category: CATEGORY_LABELS[settings.appDictationCategory].label.toLowerCase() })
  const instructions = settings.preferences.filter((preference) => preference.text.trim()).length

  return (
    <Screen topInset title={t('common.personalize')} lead={t('personalize.teachUndertoneHowYou')}>
      <Section title={t('personalize.you')} note={t('personalize.usedSoYourName')}>
        <Field
          placeholder={t('personalize.yourName')}
          value={name}
          onChangeText={setName}
          onEndEditing={() => name.trim() !== settings.userName && updateSettings({ userName: name.trim() })}
          onBlur={() => name.trim() !== settings.userName && updateSettings({ userName: name.trim() })}
          autoCapitalize="words"
          autoComplete="name"
          textContentType="name"
          returnKeyType="done"
        />
      </Section>
      <Section title={t('personalize.writing')}>
        <Card>
          <Row
            icon="style"
            label={t('common.style')}
            detail={styleSummary + (instructions ? plural(instructions, 'personalize.instruction', 'personalize.instructions') : '')}
            onPress={() => router.push('/style')}
          />
          <Row
            icon="book"
            label={t('common.dictionary')}
            detail={dictionary ? plural(dictionary.length, 'personalize.dictionaryWord', 'personalize.dictionaryWords') : undefined}
            onPress={() => router.push('/dictionary')}
          />
          <Row
            icon="snippet"
            label={t('common.snippets')}
            detail={snippets ? t('personalize.saved', { count: snippets.length }) : undefined}
            onPress={() => router.push('/snippets')}
            last
          />
        </Card>
      </Section>
    </Screen>
  )
}
