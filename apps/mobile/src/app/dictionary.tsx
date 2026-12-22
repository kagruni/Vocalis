import { useState } from 'react'
import { View } from 'react-native'
import type { DictionaryEntry } from '@undertone/core/types'
import { EntryEditor } from '../components/EntryEditor'
import { Button, Card, Empty, Row, Screen, Section } from '../components/ui'
import { useApp, useData } from '../state/AppState'
import { spacing } from '../theme/colors'
import { t } from '../i18n'

const FIELDS = [
  { key: 'phrase', label: t('dictionary.wordOrPhrase'), placeholder: t('dictionary.eGUndertoneKubernetes') },
  {
    key: 'replaceWith',
    label: t('dictionary.replaceWithOptional'),
    placeholder: t('dictionary.eGUndertone'),
    hint: t('dictionary.fillThisInWhen'),
  },
]

export default function Dictionary() {
  const { repository, dataChanged } = useApp()
  const { data: entries } = useData((store) => store.listDictionary())
  const [editing, setEditing] = useState<DictionaryEntry | null>(null)

  const save = async (values: Record<string, string>, id?: string) => {
    await repository.saveDictionaryEntry({ id, phrase: values.phrase ?? '', replaceWith: values.replaceWith || null })
    setEditing(null)
    dataChanged()
  }

  return (
    <Screen lead={t('dictionary.namesJargonAndWords')}>
      <Section title={editing ? t('common.edit') : t('dictionary.addAWord')}>
        <EntryEditor
          key={editing?.id ?? 'new'}
          fields={FIELDS}
          initial={{ phrase: editing?.phrase ?? '', replaceWith: editing?.replaceWith ?? '' }}
          submitLabel={editing ? t('common.save') : t('common.add')}
          onSubmit={(values) => save(values, editing?.id)}
          onCancel={editing ? () => setEditing(null) : undefined}
        />
      </Section>
      <Section title={t('dictionary.yourWords')}>
        {entries === null ? null : entries.length === 0 ? (
          <Empty title={t('dictionary.nothingHereYet')} detail={t('dictionary.addTheNamesAnd')} />
        ) : (
          <Card>
            {entries.map((entry, index) => (
              <Row
                key={entry.id}
                label={entry.replaceWith ? `${entry.phrase} → ${entry.replaceWith}` : entry.phrase}
                detail={entry.replaceWith ? t('dictionary.replacement') : t('dictionary.spelling')}
                last={index === entries.length - 1}
                right={
                  <View style={{ flexDirection: 'row', gap: spacing.xs }}>
                    <Button small kind="ghost" label={t('common.edit')} accessibilityLabel={t('dictionary.edit2', { phrase: entry.phrase })} onPress={() => setEditing(entry)} />
                    <Button
                      small
                      kind="ghost"
                      icon="trash"
                      label=""
                      accessibilityLabel={t('dictionary.delete', { phrase: entry.phrase })}
                      onPress={() => void repository.deleteDictionaryEntry(entry.id).then(dataChanged)}
                    />
                  </View>
                }
              />
            ))}
          </Card>
        )}
      </Section>
    </Screen>
  )
}
