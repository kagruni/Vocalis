import { useState } from 'react'
import { View } from 'react-native'
import type { Snippet } from '@undertone/core/types'
import { EntryEditor } from '../components/EntryEditor'
import { Button, Card, Empty, Row, Screen, Section } from '../components/ui'
import { useApp, useData } from '../state/AppState'
import { spacing } from '../theme/colors'
import { t } from '../i18n'

const FIELDS = [
  { key: 'trigger', label: t('snippets.whenYouSay'), placeholder: t('snippets.eGMyAddress') },
  { key: 'expansion', label: t('snippets.insert'), placeholder: t('snippets.eG12Harbour'), multiline: true },
]

export default function Snippets() {
  const { repository, dataChanged } = useApp()
  const { data: snippets } = useData((store) => store.listSnippets())
  const [editing, setEditing] = useState<Snippet | null>(null)

  const save = async (values: Record<string, string>, id?: string) => {
    await repository.saveSnippet({ id, trigger: values.trigger ?? '', expansion: values.expansion ?? '' })
    setEditing(null)
    dataChanged()
  }

  return (
    <Screen lead={t('snippets.sayAShortCue')}>
      <Section title={editing ? t('common.edit') : t('snippets.addASnippet')}>
        <EntryEditor
          key={editing?.id ?? 'new'}
          fields={FIELDS}
          initial={{ trigger: editing?.trigger ?? '', expansion: editing?.expansion ?? '' }}
          submitLabel={editing ? t('common.save') : t('common.add')}
          onSubmit={(values) => save(values, editing?.id)}
          onCancel={editing ? () => setEditing(null) : undefined}
        />
      </Section>
      <Section title={t('snippets.yourSnippets')}>
        {snippets === null ? null : snippets.length === 0 ? (
          <Empty title={t('snippets.noSnippetsYet')} detail={t('snippets.saveTheThingsYou')} />
        ) : (
          <Card>
            {snippets.map((snippet, index) => (
              <Row
                key={snippet.id}
                label={`“${snippet.trigger}”`}
                detail={snippet.expansion}
                last={index === snippets.length - 1}
                right={
                  <View style={{ flexDirection: 'row', gap: spacing.xs }}>
                    <Button small kind="ghost" label={t('common.edit')} accessibilityLabel={t('snippets.edit2', { trigger: snippet.trigger })} onPress={() => setEditing(snippet)} />
                    <Button
                      small
                      kind="ghost"
                      icon="trash"
                      label=""
                      accessibilityLabel={t('snippets.delete', { trigger: snippet.trigger })}
                      onPress={() => void repository.deleteSnippet(snippet.id).then(dataChanged)}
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
