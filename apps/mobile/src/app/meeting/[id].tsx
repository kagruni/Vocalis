import { TRANSLATION_LANGUAGES } from '@undertone/core/defaults'
import { translationLanguageName } from '@undertone/core/prompts'
import { talkTimes } from '@undertone/core/speakers'
import type { MeetingDetail, MeetingSegment, MeetingSpeaker, Todo } from '@undertone/core/types'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { Icon } from '../../components/Icon'
import { NotesText, Transcript, useNow } from '../../components/MeetingParts'
import { ChoiceSheet, LanguageSheet, TextSheet, type SheetOption } from '../../components/Sheet'
import { Button, Card, Field, Notice, Row, Screen, Section, type } from '../../components/ui'
import { confirm } from '../../lib/confirm'
import { formatBytes, formatDuration } from '../../lib/format'
import { meetingAudioFiles } from '../../lib/meetings/files'
import { removeSharedMarkdown, shareMeetingMarkdown } from '../../lib/meetings/share'
import { notesMissSpeakers, refreshNotesNames } from '../../lib/meetings/speakers'
import { useApp, useData } from '../../state/AppState'
import { useMeetings, useNotetaker } from '../../state/Meetings'
import { spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import { t } from '../../i18n'

const SAVE_DELAY_MS = 800

/** One meeting: live while it records, then its notes, action items, speakers and transcript. */
export default function MeetingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const state = useNotetaker()
  const live = state.meetingId === id && state.status !== 'idle'
  const { data: meeting, reload } = useData((repository) => repository.meetings.getMeetingDetail(id), [id])

  if (meeting === null) {
    return (
      <Screen>
        <ActivityIndicator />
      </Screen>
    )
  }
  return live ? <LiveMeeting meeting={meeting} /> : <FinishedMeeting meeting={meeting} reload={reload} />
}

/** Saves the user's own notes and the title a moment after typing stops, and when leaving. */
function useMeetingEditor(meeting: MeetingDetail) {
  const { repository, dataChanged } = useApp()
  const { notetaker } = useMeetings()
  const [title, setTitle] = useState(meeting.title)
  const [userNotes, setUserNotes] = useState(meeting.userNotes)
  const pending = useRef<{ title?: string; userNotes?: string }>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // A generated title arrives after the notes are written.
  useEffect(() => {
    if (pending.current.title === undefined) setTitle(meeting.title)
  }, [meeting.title])

  const flush = useRef(async () => {})
  flush.current = async () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const patch = pending.current
    pending.current = {}
    if (patch.title !== undefined && !patch.title.trim()) delete patch.title
    if (Object.keys(patch).length === 0) return
    if (patch.title !== undefined) notetaker.titleWasEdited(meeting.id, patch.title.trim())
    await repository.meetings.updateMeeting(meeting.id, { ...patch, ...(patch.title !== undefined ? { title: patch.title.trim() } : {}) })
    dataChanged()
  }
  useEffect(() => () => void flush.current(), [])

  const change = (patch: { title?: string; userNotes?: string }) => {
    pending.current = { ...pending.current, ...patch }
    if (patch.title !== undefined) setTitle(patch.title)
    if (patch.userNotes !== undefined) setUserNotes(patch.userNotes)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush.current(), SAVE_DELAY_MS)
  }
  return { title, userNotes, change, flush: () => flush.current() }
}

const PROCESSING_STEP = {
  transcript: t('meetingDetail.finishingTheTranscript'),
  notes: t('meetingDetail.writingTheNotes'),
} as const

function LiveMeeting({ meeting }: { meeting: MeetingDetail }) {
  const { notetaker } = useMeetings()
  const { providers } = useApp()
  const state = useNotetaker()
  const { colors } = useTheme()
  const now = useNow()
  const editor = useMeetingEditor(meeting)
  const [picking, setPicking] = useState(false)
  const [translationError, setTranslationError] = useState<string | null>(null)
  const processing = state.status === 'processing'
  const paused = state.status === 'paused'

  const translate = (language: string | null) => {
    setTranslationError(null)
    try {
      notetaker.setTranslation(language)
    } catch (error) {
      setTranslationError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: processing ? t('common.writingUp') : t('common.recording') }} />
      <Card style={{ padding: spacing.lg, marginBottom: spacing.lg }}>
        <View style={styles.liveHeader}>
          <View style={[styles.dot, { backgroundColor: paused ? colors.warn : processing ? colors.inkFaint : colors.bad, opacity: paused || processing ? 1 : 0.4 + Math.min(0.6, state.level * 8) }]} />
          <Text accessibilityLiveRegion="polite" style={[type.bodyStrong, { color: paused ? colors.warn : colors.ink, flex: 1 }]}>
            {processing ? (state.step ? PROCESSING_STEP[state.step] : t('meetingDetail.writingTheNotes')) : paused ? t('common.paused', { reason: state.pausedReason ?? t('common.microphoneBusy') }) : t('common.recording')}
          </Text>
          {state.startedAt && !processing ? (
            <Text style={[type.bodyStrong, { color: colors.inkSoft, fontVariant: ['tabular-nums'] }]}>{formatDuration(now - state.startedAt)}</Text>
          ) : null}
        </View>
        <Text style={[type.footnote, { color: colors.inkFaint, marginTop: spacing.sm }]}>
          {processing
            ? t('meetingDetail.finishingTheTranscriptThen')
            : paused
              ? t('meetingDetail.recordingPicksUpAgain')
              : state.streaming
                ? t('meetingDetail.theTranscriptFollowsAlong')
                : t('meetingDetail.theTranscriptFillsIn')}
        </Text>
        {processing ? (
          <ActivityIndicator style={{ marginTop: spacing.md }} color={colors.accent} />
        ) : (
          <View style={styles.actions}>
            <Button kind="primary" icon="stop" label={t('meetingDetail.stopAndWriteNotes')} onPress={() => void editor.flush().then(() => notetaker.stop())} style={{ marginTop: spacing.md }} />
            <Button
              icon="translate"
              label={state.translateTo ? translationLanguageName(state.translateTo) : t('meetingDetail.translateTo')}
              accessibilityLabel={state.translateTo ? t('meetingDetail.translatingIntoChange', { language: translationLanguageName(state.translateTo) }) : t('meetingDetail.translateToAnotherLanguage')}
              disabled={!providers.languageModel()}
              onPress={() => setPicking(true)}
              style={{ marginTop: spacing.md }}
            />
          </View>
        )}
      </Card>
      {state.message ? <Notice tone="warn">{state.message}</Notice> : null}
      {translationError ? <Notice tone="bad">{translationError}</Notice> : null}
      {state.translationPaused ? (
        <Notice tone="warn" action={state.translateTo ? <Button small label={t('meetingDetail.resume')} onPress={() => translate(state.translateTo)} /> : undefined}>
          {state.translationPaused}
        </Notice>
      ) : null}

      <Field label={t('common.title')} value={editor.title} onChangeText={(title) => editor.change({ title })} returnKeyType="done" />
      <Field
        label={t('meetingDetail.yourNotes')}
        hint={t('meetingDetail.typeWhatMattersAs')}
        multiline
        value={editor.userNotes}
        onChangeText={(userNotes) => editor.change({ userNotes })}
      />

      <Section title={t('common.transcript')} note={state.translateTo ? t('meetingDetail.linesAreTranslatedInto', { language: translationLanguageName(state.translateTo) }) : undefined}>
        <Transcript segments={state.segments} partial={state.partial} awaiting={state.awaiting} />
      </Section>

      <LanguageSheet visible={picking} onClose={() => setPicking(false)} languages={TRANSLATION_LANGUAGES} current={state.translateTo} onPick={translate} />
    </Screen>
  )
}

type Pending =
  | { kind: 'speaker'; speaker: MeetingSpeaker }
  | { kind: 'rename'; speaker: MeetingSpeaker }
  | { kind: 'merge'; speaker: MeetingSpeaker }
  | { kind: 'line'; segment: MeetingSegment }
  | { kind: 'assign'; segment: MeetingSegment }
  | { kind: 'folder' }
  | { kind: 'newFolder' }
  | null

function FinishedMeeting({ meeting, reload }: { meeting: MeetingDetail; reload(): void }) {
  const router = useRouter()
  const { repository, dataChanged, providers } = useApp()
  const { notetaker, speakers: separator, unfinished, refreshUnfinished } = useMeetings()
  const state = useNotetaker()
  const { colors } = useTheme()
  const editor = useMeetingEditor(meeting)
  const [audioMs, setAudioMs] = useState(0)
  /** The recording's size, and when it is deleted by itself if kept only for telling voices apart. */
  const [audioBytes, setAudioBytes] = useState(0)
  const [keptUntil, setKeptUntil] = useState<number | null>(null)
  /** Stretches of the recording whose transcription failed. */
  const [missing, setMissing] = useState(0)
  const [failure, setFailure] = useState<string | null>(null)
  const [sheet, setSheet] = useState<Pending>(null)
  const { data: folders } = useData((store) => store.meetings.listFolders(), [])
  const { data: people } = useData((store) => store.meetings.listPeople(), [])
  const working = state.finishing === meeting.id
  const isUnfinished = unfinished.some((item) => item.meeting.id === meeting.id)
  const speakers = meeting.speakers ?? []
  const separating = meeting.speakerStatus === 'running' || separator.isRunning(meeting.id) || notetaker.isSeparating(meeting.id)

  useEffect(() => {
    let live = true
    void meetingAudioFiles.recordedMs(meeting.id).then((ms) => live && setAudioMs(ms), () => {})
    void meetingAudioFiles.audioBytes(meeting.id).then((bytes) => live && setAudioBytes(bytes), () => {})
    void notetaker.separationAudioKeptUntil(meeting.id).then((until) => live && setKeptUntil(until), () => {})
    void meetingAudioFiles.untranscribed(meeting.id).then((spans) => live && setMissing(spans.length), () => {})
    return () => {
      live = false
    }
  }, [meeting.id, meeting.status, meeting.error, meeting.speakerStatus, notetaker])

  // A separation that starts while a correction is open would replace the lines it changes.
  useEffect(() => {
    if (separating) setSheet((current) => (current && current.kind !== 'folder' && current.kind !== 'newFolder' ? null : current))
  }, [separating])

  const run = (work: () => Promise<unknown>) => {
    setFailure(null)
    work()
      .catch((error: unknown) => setFailure(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        refreshUnfinished()
        reload()
        dataChanged()
      })
  }

  /** A speaker correction, then the new names carried into the notes and action items. */
  const correct = (work: () => Promise<unknown>) =>
    run(async () => {
      if (meeting.speakerStatus === 'running' || notetaker.isSeparating(meeting.id)) throw new Error(t('meetingDetail.waitUntilTheVoices'))
      await work()
      await refreshNotesNames(repository.meetings, meeting.id)
    })

  const toggle = async (todo: Todo) => {
    await repository.meetings.saveTodo({ id: todo.id, text: todo.text, done: !todo.done })
    dataChanged()
  }

  const remove = () =>
    confirm(t('common.deleteThisMeeting'), t('meetingDetail.itsNotesTranscriptAction'), t('common.delete'), () => {
      run(async () => {
        await notetaker.deleteMeeting(meeting.id)
        removeSharedMarkdown(meeting.id)
        router.back()
      })
    })

  const length = meeting.endedAt ? formatDuration(meeting.endedAt - meeting.startedAt) : null
  const canRewrite = providers.languageModel() !== null && meeting.segments.length > 0
  const busy = state.finishing !== null || state.status !== 'idle'
  const folder = folders?.find((item) => item.id === meeting.folderId) ?? null
  const talk = talkTimes(meeting.segments)
  // Voices on the other side of a call ("Me" and "Them" in an import) are never the same person.
  const others = (speaker: MeetingSpeaker) => speakers.filter((other) => other.id !== speaker.id && other.channel === speaker.channel)
  const peopleNames = (people ?? []).map((person) => person.name)

  const speakerOptions = (speaker: MeetingSpeaker): SheetOption[] => [
    { label: t('common.rename'), detail: t('meetingDetail.everyLineOfThis'), icon: 'person', onPress: () => setSheet({ kind: 'rename', speaker }) },
    ...(speaker.nameSource === 'suggested'
      ? [{ label: t('meetingDetail.yesThisIs', { displayName: speaker.displayName }), detail: t('meetingDetail.theNameWasSuggested'), icon: 'check' as const, onPress: () => correct(() => repository.meetings.confirmSpeaker(speaker.id)) }]
      : []),
    ...(others(speaker).length > 0 ? [{ label: t('meetingDetail.samePersonAs'), detail: t('meetingDetail.mergeTwoVoicesInto'), icon: 'meeting' as const, onPress: () => setSheet({ kind: 'merge', speaker }) }] : []),
    ...(speaker.personId || speaker.nameSource === 'suggested'
      ? [{ label: t('meetingDetail.forgetTheName'), detail: t('meetingDetail.backToANumbered'), icon: 'undo' as const, onPress: () => correct(() => repository.meetings.nameSpeaker(speaker.id, null)) }]
      : []),
  ]
  const lineOptions = (segment: MeetingSegment): SheetOption[] => {
    const voice = speakers.find((speaker) => speaker.id === segment.speakerId)
    return [
      ...(voice ? [{ label: t('meetingDetail.rename2', { displayName: voice.displayName }), detail: t('meetingDetail.everyLineOfThis'), icon: 'person' as const, onPress: () => setSheet({ kind: 'rename', speaker: voice }) }] : []),
      { label: t('meetingDetail.onlyThisLineIs'), detail: t('meetingDetail.someoneElseSaidIt'), icon: 'person' as const, onPress: () => setSheet({ kind: 'assign', segment }) },
      ...(voice ? [{ label: t('meetingDetail.splitFromHere'), detail: t('meetingDetail.thisLineAndThe'), icon: 'meeting' as const, onPress: () => correct(() => repository.meetings.splitSpeaker(segment.id)) }] : []),
    ]
  }
  const folderOptions: SheetOption[] = [
    { label: t('common.noFolder'), selected: !meeting.folderId, onPress: () => run(() => repository.meetings.updateMeeting(meeting.id, { folderId: null })) },
    ...(folders ?? []).map((item) => ({
      label: item.name,
      icon: 'folder' as const,
      selected: item.id === meeting.folderId,
      onPress: () => run(() => repository.meetings.updateMeeting(meeting.id, { folderId: item.id })),
    })),
    { label: t('common.newFolderMenu'), icon: 'plus', onPress: () => setSheet({ kind: 'newFolder' }) },
  ]

  return (
    <Screen>
      <Stack.Screen options={{ title: t('common.meeting') }} />
      <Field label={t('common.title')} value={editor.title} onChangeText={(title) => editor.change({ title })} returnKeyType="done" />
      <Text style={[type.footnote, { color: colors.inkSoft, marginBottom: spacing.md }]}>
        {new Date(meeting.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
        {length ? ` · ${length}` : ''}
        {meeting.participants.length > 0 ? ` · ${meeting.participants.join(', ')}` : ''}
        {meeting.importSource ? t('meetingDetail.imported') : ''}
      </Text>
      <View style={styles.actions}>
        <Button small icon="question" label={t('common.ask')} disabled={!providers.languageModel()} onPress={() => router.push({ pathname: '/meeting/ask', params: { meeting: meeting.id } })} />
        <Button
          small
          icon="pin"
          label={meeting.pinned ? t('common.pinned') : t('meetingDetail.pin')}
          accessibilityLabel={meeting.pinned ? t('meetingDetail.unpinThisMeeting') : t('meetingDetail.pinThisMeetingTo')}
          kind={meeting.pinned ? 'primary' : 'secondary'}
          onPress={() => run(() => repository.meetings.updateMeeting(meeting.id, { pinned: !meeting.pinned }))}
        />
        <Button small icon="folder" label={folder ? folder.name : t('meetingDetail.addToFolder')} onPress={() => setSheet({ kind: 'folder' })} />
      </View>

      {working ? (
        <Notice tone="info">{t('meetingDetail.workingOnThisMeeting')}</Notice>
      ) : isUnfinished ? (
        <Notice tone="warn" action={<Button small kind="primary" label={t('common.finish')} disabled={busy} onPress={() => run(() => notetaker.recover(meeting.id))} />}>{t('meetingDetail.undertoneClosedBeforeThis', { duration: formatDuration(audioMs) })}</Notice>
      ) : meeting.error ? (
        <Notice tone="warn">{meeting.error}</Notice>
      ) : null}
      {failure ? <Notice tone="bad">{failure}</Notice> : null}
      {!working && !isUnfinished && (meeting.error || meeting.status === 'failed') ? (
        <View style={styles.actions}>
          {audioMs > 0 && missing > 0 ? (
            <Button small kind="primary" icon="retry" label={t('meetingDetail.transcribeTheMissingParts')} disabled={busy || separating} onPress={() => run(() => notetaker.recover(meeting.id))} />
          ) : null}
          {audioMs > 0 ? (
            <Button small icon="retry" label={t('meetingDetail.transcribeAgain')} disabled={busy || separating} onPress={() => run(() => notetaker.recover(meeting.id, { fromStart: true }))} />
          ) : null}
          {canRewrite ? <Button small icon="retry" label={t('meetingDetail.writeTheNotesAgain')} disabled={state.finishing !== null} onPress={() => run(() => notetaker.regenerate(meeting.id))} /> : null}
        </View>
      ) : null}

      {separating ? (
        <Notice tone="info">{t('meetingDetail.tellingTheVoicesApart2')}</Notice>
      ) : meeting.speakerStatus === 'failed' ? (
        <Notice
          tone="warn"
          action={
            audioMs > 0 ? (
              <View style={{ gap: spacing.xs }}>
                <Button small kind="primary" label={t('common.tryAgain')} disabled={busy} onPress={() => run(() => notetaker.identifySpeakers(meeting.id))} />
                <Button
                  small
                  kind="ghost"
                  label={audioBytes > 0 ? t('meetingDetail.deleteRecordingSize', { size: formatBytes(audioBytes) }) : t('meetingDetail.deleteRecording')}
                  onPress={() =>
                    confirm(t('meetingDetail.deleteTheRecording'), t('meetingDetail.theTranscriptAndNotes'), t('common.delete'), () =>
                      run(() => notetaker.forgetRecording(meeting.id)),
                    )
                  }
                />
              </View>
            ) : undefined
          }
        >
          {meeting.speakerMessage ?? t('meetingDetail.speakersCouldnTBe')}
          {audioMs > 0
            ? keptUntil
              ? t('meetingDetail.theRecordingIsKeptUntil', {
                  duration: formatDuration(audioMs),
                  date: new Date(keptUntil).toLocaleDateString(undefined, { dateStyle: 'medium' }),
                })
              : t('meetingDetail.theRecordingIsKept', { duration: formatDuration(audioMs) })
            : ''}
        </Notice>
      ) : meeting.speakerStatus === 'unavailable' && meeting.speakerMessage ? (
        <Notice tone="info">{meeting.speakerMessage}</Notice>
      ) : null}
      {!separating && canRewrite && notesMissSpeakers(meeting, speakers) ? (
        <Notice tone="info" action={<Button small label={t('meetingDetail.writeAgain')} disabled={state.finishing !== null} onPress={() => run(() => notetaker.regenerate(meeting.id))} />}>
          {t('meetingDetail.theVoicesWereTold')}
        </Notice>
      ) : null}

      {meeting.summary.trim() ? (
        <Section title={t('common.notes')}>
          <Card style={{ padding: spacing.lg }}>
            <NotesText markdown={meeting.summary} />
          </Card>
        </Section>
      ) : null}

      {meeting.todos.length > 0 ? (
        <Section title={t('meetingDetail.actionItems')}>
          <Card>
            {meeting.todos.map((todo, index) => (
              <Pressable
                key={todo.id}
                onPress={() => void toggle(todo)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: todo.done }}
                style={[styles.todo, index < meeting.todos.length - 1 && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth }]}
              >
                <Icon name={todo.done ? 'check' : 'circle'} size={20} color={todo.done ? colors.good : colors.inkFaint} />
                <Text style={[type.body, { color: todo.done ? colors.inkFaint : colors.ink, flex: 1, textDecorationLine: todo.done ? 'line-through' : 'none' }]}>
                  {todo.owner ? <Text style={type.bodyStrong}>{todo.owner}: </Text> : null}
                  {todo.text}
                </Text>
              </Pressable>
            ))}
          </Card>
        </Section>
      ) : null}

      {speakers.length > 0 ? (
        <Section title={t('common.speakers')} note={separating ? t('meetingDetail.namesCanBeChanged') : t('meetingDetail.tapAVoiceTo')}>
          <Card>
            {speakers.map((speaker, index) => (
              <Row
                key={speaker.id}
                icon="person"
                label={speaker.displayName}
                detail={[
                  formatDuration(talk.get(speaker.id) ?? 0),
                  speaker.nameSource === 'suggested' ? t('meetingDetail.suggestedName') : speaker.nameSource === 'import' ? t('meetingDetail.fromTheImport') : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                onPress={separating ? undefined : () => setSheet({ kind: 'speaker', speaker })}
                last={index === speakers.length - 1}
              />
            ))}
          </Card>
        </Section>
      ) : null}

      <Field label={t('meetingDetail.yourNotes')} multiline value={editor.userNotes} onChangeText={(userNotes) => editor.change({ userNotes })} />

      <Section title={t('common.transcript')}>
        <Transcript segments={meeting.segments} speakers={speakers} onLinePress={separating ? undefined : (segment) => setSheet({ kind: 'line', segment })} />
      </Section>

      <View style={styles.actions}>
        <Button small icon="share" label={t('common.shareAsMarkdown')} onPress={() => run(() => shareMeetingMarkdown(meeting))} />
        <Button small kind="danger" icon="trash" label={t('common.delete')} onPress={remove} />
      </View>

      <ChoiceSheet
        visible={sheet?.kind === 'speaker'}
        onClose={() => setSheet((current) => (current?.kind === 'speaker' ? null : current))}
        title={sheet?.kind === 'speaker' ? sheet.speaker.displayName : undefined}
        options={sheet?.kind === 'speaker' ? speakerOptions(sheet.speaker) : []}
      />
      <ChoiceSheet
        visible={sheet?.kind === 'line'}
        onClose={() => setSheet((current) => (current?.kind === 'line' ? null : current))}
        title={t('meetingDetail.whoSaidThis')}
        options={sheet?.kind === 'line' ? lineOptions(sheet.segment) : []}
      />
      <ChoiceSheet
        visible={sheet?.kind === 'merge'}
        onClose={() => setSheet((current) => (current?.kind === 'merge' ? null : current))}
        title={sheet?.kind === 'merge' ? t('meetingDetail.isTheSamePerson', { displayName: sheet.speaker.displayName }) : undefined}
        options={
          sheet?.kind === 'merge'
            ? others(sheet.speaker).map((other) => ({ label: other.displayName, icon: 'person' as const, onPress: () => correct(() => repository.meetings.mergeSpeakers(sheet.speaker.id, other.id)) }))
            : []
        }
      />
      <ChoiceSheet visible={sheet?.kind === 'folder'} onClose={() => setSheet((current) => (current?.kind === 'folder' ? null : current))} title={t('common.folder')} options={folderOptions} />
      <TextSheet
        visible={sheet?.kind === 'rename'}
        onClose={() => setSheet((current) => (current?.kind === 'rename' ? null : current))}
        title={t('meetingDetail.whoIsThis')}
        initial={sheet?.kind === 'rename' && (sheet.speaker.personId || sheet.speaker.nameSource === 'suggested') ? sheet.speaker.displayName : ''}
        placeholder={t('meetingDetail.theirName')}
        action={t('common.save')}
        suggestions={peopleNames}
        onSubmit={(name) => {
          if (sheet?.kind === 'rename') correct(() => repository.meetings.renameSpeaker(sheet.speaker.id, name))
        }}
      />
      <TextSheet
        visible={sheet?.kind === 'assign'}
        onClose={() => setSheet((current) => (current?.kind === 'assign' ? null : current))}
        title={t('meetingDetail.whoSaidThisLine')}
        placeholder={t('meetingDetail.theirName')}
        action={t('common.save')}
        suggestions={[...new Set([...speakers.map((speaker) => speaker.displayName), ...peopleNames])]}
        onSubmit={(name) => {
          if (sheet?.kind !== 'assign' || !name.trim()) return
          const voice = speakers.find((speaker) => speaker.displayName === name.trim() && speaker.channel === sheet.segment.speaker)
          correct(() => repository.meetings.assignSegment(sheet.segment.id, voice ? { speakerId: voice.id } : { name }))
        }}
      />
      <TextSheet
        visible={sheet?.kind === 'newFolder'}
        onClose={() => setSheet((current) => (current?.kind === 'newFolder' ? null : current))}
        title={t('common.newFolder')}
        placeholder={t('common.folderName')}
        action={t('common.createAndMove')}
        onSubmit={(name) =>
          run(async () => {
            const created = await repository.meetings.saveFolder({ name })
            await repository.meetings.updateMeeting(meeting.id, { folderId: created.id })
          })
        }
      />
    </Screen>
  )
}

const styles = StyleSheet.create({
  liveHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dot: { width: 12, height: 12, borderRadius: 6 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.lg },
  todo: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
})
