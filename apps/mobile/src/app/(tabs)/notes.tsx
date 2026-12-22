import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Button, Card, Empty, Field, Row, Screen } from '../../components/ui'
import { formatWhen, noteTitle } from '../../lib/format'
import { useData } from '../../state/AppState'
import { spacing } from '../../theme/colors'
import { t } from '../../i18n'

export default function Notes() {
  const router = useRouter()
  const [search, setSearch] = useState('')
  const { data: notes } = useData((repository) => repository.listNotes())
  const query = search.trim().toLowerCase()
  const shown = (notes ?? []).filter((note) => !query || `${note.title}\n${note.content}`.toLowerCase().includes(query))

  return (
    <Screen topInset title={t('common.notes')} lead={t('notes.aScratchpadForThoughts')}>
      <Button kind="primary" icon="plus" label={t('notes.newNote')} onPress={() => router.push('/note/new')} style={{ marginBottom: spacing.lg }} />
      {notes && notes.length > 3 ? <Field placeholder={t('notes.searchNotes')} value={search} onChangeText={setSearch} autoCorrect={false} /> : null}
      {notes === null ? null : shown.length === 0 ? (
        <Empty title={query ? t('common.nothingMatches') : t('notes.noNotesYet')} detail={query ? undefined : t('notes.startOneWithNew')} />
      ) : (
        <Card>
          {shown.map((note, index) => (
            <Row
              key={note.id}
              label={noteTitle(note.title, note.content)}
              detail={`${formatWhen(note.updatedAt)}${note.content.trim() ? ` · ${note.content.trim().replace(/\s+/g, ' ').slice(0, 80)}` : ''}`}
              onPress={() => router.push({ pathname: '/note/[id]', params: { id: note.id } })}
              last={index === shown.length - 1}
            />
          ))}
        </Card>
      )}
    </Screen>
  )
}
