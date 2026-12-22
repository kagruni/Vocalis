import type { Todo } from '@undertone/core/types'
import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Icon } from '../components/Icon'
import { ChoiceSheet, TextSheet } from '../components/Sheet'
import { Button, Card, Empty, Field, Notice, Screen, Section, Segmented, type } from '../components/ui'
import { useApp, useData } from '../state/AppState'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

type Filter = 'open' | 'done' | 'all'

/** To-dos: every meeting's action items alongside the user's own, ticked off in one place. */
export default function Todos() {
  const router = useRouter()
  const { repository, dataChanged } = useApp()
  const { colors } = useTheme()
  const { data: todos, reload } = useData((store) => store.meetings.listTodos(), [])
  const [filter, setFilter] = useState<Filter>('open')
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [menu, setMenu] = useState<Todo | null>(null)
  const [editing, setEditing] = useState<Todo | null>(null)

  const run = (work: () => Promise<unknown>) => {
    setError(null)
    work()
      .catch((failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)))
      .finally(() => {
        reload()
        dataChanged()
      })
  }
  const add = () => {
    if (!draft.trim()) return
    const text = draft
    setDraft('')
    run(() => repository.meetings.saveTodo({ text }))
  }

  const all = todos ?? []
  const shown = all.filter((todo) => (filter === 'all' ? true : filter === 'done' ? todo.done : !todo.done))
  const open = all.filter((todo) => !todo.done).length

  return (
    <Screen lead={t('todos.actionItemsFromYour')}>
      <View style={styles.add}>
        <Field placeholder={t('todos.addAToDo')} value={draft} onChangeText={setDraft} returnKeyType="done" onSubmitEditing={add} style={{ flex: 1, marginBottom: 0 }} />
        <Button kind="primary" icon="plus" label={t('todos.add')} disabled={!draft.trim()} onPress={add} />
      </View>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <View style={{ marginBottom: spacing.lg }}>
        <Segmented<Filter>
          label={t('todos.show')}
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'open', label: open ? t('todos.openCount', { count: open }) : t('common.open') },
            { value: 'done', label: t('common.done') },
            { value: 'all', label: t('common.all') },
          ]}
        />
      </View>

      {todos === null ? null : shown.length === 0 ? (
        <Empty
          title={filter === 'done' ? t('todos.nothingTickedOffYet') : filter === 'open' && all.length > 0 ? t('todos.allDone') : t('todos.noToDosYet')}
          detail={all.length === 0 ? t('todos.actionItemsFromYour2') : undefined}
        />
      ) : (
        <Section>
          <Card>
            {shown.map((todo, index) => (
              <View key={todo.id} style={[styles.row, index < shown.length - 1 && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth }]}>
                <Pressable
                  onPress={() => run(() => repository.meetings.saveTodo({ id: todo.id, text: todo.text, done: !todo.done }))}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: todo.done }}
                  accessibilityLabel={todo.text}
                  hitSlop={11}
                >
                  <Icon name={todo.done ? 'check' : 'circle'} size={22} color={todo.done ? colors.good : colors.inkFaint} />
                </Pressable>
                <Pressable style={{ flex: 1 }} onPress={() => setMenu(todo)} accessibilityRole="button" accessibilityHint={t('todos.editOpenItsMeeting')}>
                  <Text style={[type.body, { color: todo.done ? colors.inkFaint : colors.ink, textDecorationLine: todo.done ? 'line-through' : 'none' }]}>
                    {todo.owner ? <Text style={type.bodyStrong}>{todo.owner}: </Text> : null}
                    {todo.text}
                  </Text>
                  {todo.meetingTitle ? (
                    <Text style={[type.footnote, { color: colors.inkSoft, marginTop: 2 }]} numberOfLines={1}>{t('todos.from', { meetingTitle: todo.meetingTitle })}</Text>
                  ) : null}
                </Pressable>
              </View>
            ))}
          </Card>
        </Section>
      )}

      <ChoiceSheet
        visible={menu !== null}
        onClose={() => setMenu(null)}
        title={menu?.text}
        options={
          menu
            ? [
                { label: t('common.edit'), icon: 'style', onPress: () => setEditing(menu) },
                ...(menu.meetingId ? [{ label: t('todos.openTheMeeting'), icon: 'meeting' as const, onPress: () => router.push(`/meeting/${menu.meetingId}`) }] : []),
                { label: t('common.delete'), icon: 'trash', danger: true, onPress: () => run(() => repository.meetings.deleteTodo(menu.id)) },
              ]
            : []
        }
      />
      <TextSheet
        visible={editing !== null}
        onClose={() => setEditing(null)}
        title={t('todos.editToDo')}
        initial={editing?.text ?? ''}
        action={t('common.save')}
        onSubmit={(text) => {
          if (editing && text.trim()) run(() => repository.meetings.saveTodo({ id: editing.id, text }))
        }}
      />
    </Screen>
  )
}

const styles = StyleSheet.create({
  add: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
})
