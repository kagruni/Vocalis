import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { StyleSheet, Text, TextInput, View } from 'react-native'
import { MicButton } from '../../components/MicButton'
import { Button, Notice, type } from '../../components/ui'
import { useMicrophoneAccess } from '../../components/DictationPanel'
import { confirm } from '../../lib/confirm'
import { useApp, useDictation } from '../../state/AppState'
import { spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import { t } from '../../i18n'

const SAVE_DELAY_MS = 600

export default function NoteEditor() {
  const { id: param } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const { repository, dataChanged, dictation } = useApp()
  const state = useDictation()
  const { colors, scheme } = useTheme()
  const [access, requestAccess] = useMicrophoneAccess()

  const [id, setId] = useState<string | null>(param && param !== 'new' ? param : null)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [loaded, setLoaded] = useState(param === 'new')
  const dirty = useRef(false)
  const dictatingHere = useRef(false)

  useEffect(() => {
    if (!id || loaded) return
    void repository.getNote(id).then((note) => {
      if (note) {
        setTitle(note.title)
        setContent(note.content)
      }
      setLoaded(true)
    })
  }, [id, loaded, repository])

  // Saves a moment after typing stops, and when leaving.
  const latest = useRef({ id, title, content })
  latest.current = { id, title, content }
  const save = useRef(async () => {
    if (!dirty.current) return
    dirty.current = false
    const { id: current, title: noteTitle, content: noteContent } = latest.current
    if (!current && !noteTitle.trim() && !noteContent.trim()) return
    const saved = await repository.saveNote({ id: current ?? undefined, title: noteTitle, content: noteContent })
    if (!current) setId(saved.id)
    dataChanged()
  }).current
  useEffect(() => {
    if (!dirty.current) return
    const timer = setTimeout(() => void save(), SAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [title, content, save])
  useEffect(() => () => void save(), [save])

  // A dictation started here is appended to the note when it finishes.
  useEffect(() => {
    if (!dictatingHere.current) return
    if (state.phase === 'done' && state.result) {
      dictatingHere.current = false
      const text = state.result.text.trim()
      dirty.current = true
      setContent((current) => (current.trim() ? `${current.replace(/\s+$/, '')}\n${text}` : text))
      dictation.dismiss()
    } else if (state.phase === 'idle' || state.phase === 'error') {
      dictatingHere.current = false
    }
  }, [state, dictation])

  const startDictation = async () => {
    const granted = access === 'granted' || (access === 'ask' && (await requestAccess()) === 'granted')
    if (!granted) return
    dictatingHere.current = true
    await dictation.start()
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <Stack.Screen
        options={{
          title: '',
          headerRight: () =>
            id ? (
              <Button
                small
                kind="ghost"
                icon="trash"
                label={t('common.delete')}
                accessibilityLabel={t('noteDetail.deleteNote')}
                onPress={() =>
                  confirm(t('noteDetail.deleteThisNote'), t('noteDetail.itIsRemovedFrom'), t('common.delete'), () => {
                    dirty.current = false
                    void repository.deleteNote(id).then(() => {
                      dataChanged()
                      router.back()
                    })
                  })
                }
              />
            ) : null,
        }}
      />
      <View style={styles.body}>
        <TextInput
          value={title}
          onChangeText={(value) => {
            dirty.current = true
            setTitle(value)
          }}
          placeholder={t('common.title')}
          placeholderTextColor={colors.inkFaint}
          keyboardAppearance={scheme}
          accessibilityLabel={t('common.title')}
          style={[type.title, { color: colors.ink, paddingVertical: spacing.sm }]}
        />
        <TextInput
          value={content}
          onChangeText={(value) => {
            dirty.current = true
            setContent(value)
          }}
          placeholder={t('noteDetail.writeOrDictate')}
          placeholderTextColor={colors.inkFaint}
          keyboardAppearance={scheme}
          accessibilityLabel={t('common.note')}
          multiline
          textAlignVertical="top"
          style={[type.body, styles.content, { color: colors.ink }]}
        />
      </View>
      <View style={[styles.dock, { borderTopColor: colors.line, backgroundColor: colors.surface }]}>
        {state.phase === 'error' && state.error ? <Notice tone="bad">{state.error.message}</Notice> : null}
        {state.notice ? <Notice>{state.notice}</Notice> : null}
        <View style={styles.dockRow}>
          <View style={{ margin: -14 }}>
            <MicButton
              size={56}
              phase={state.phase}
              level={state.level}
              disabled={access === 'blocked' || access === 'unavailable'}
              onStart={() => void startDictation()}
              onStop={() => void dictation.stop()}
            />
          </View>
          <Text accessibilityLiveRegion="polite" style={[type.footnote, { color: colors.inkSoft, flex: 1 }]}>
            {state.phase === 'listening'
              ? t('noteDetail.listeningTapToAdd')
              : state.phase === 'processing'
                ? t('noteDetail.transcribing')
                : access === 'unavailable'
                  ? t('noteDetail.recordingNeedsADevelopment')
                  : t('noteDetail.dictateIntoThisNote')}
          </Text>
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  body: { flex: 1, paddingHorizontal: spacing.lg, width: '100%', maxWidth: 720, alignSelf: 'center' },
  // outlineWidth: no browser focus ring around the page-sized field in the web preview.
  content: { flex: 1, paddingTop: spacing.sm, outlineWidth: 0 },
  dock: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.xl },
  dockRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, maxWidth: 720, width: '100%', alignSelf: 'center' },
})
