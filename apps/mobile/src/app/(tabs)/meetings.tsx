import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Text, View } from 'react-native'
import type { Meeting } from '@undertone/core/types'
import { Icon } from '../../components/Icon'
import { STATUS_LABEL, useNow } from '../../components/MeetingParts'
import { ChoiceSheet, Chips, TextSheet, type SheetOption } from '../../components/Sheet'
import { Button, Card, Empty, Field, Notice, Row, Screen, Section, type } from '../../components/ui'
import { confirm } from '../../lib/confirm'
import { formatDuration, formatWhen } from '../../lib/format'
import { removeSharedMarkdown, shareMeetingMarkdown } from '../../lib/meetings/share'
import { useApp, useData } from '../../state/AppState'
import { useMeetings, useNotetaker } from '../../state/Meetings'
import { spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import { t } from '../../i18n'

/** `all`, `pinned`, or a folder's id. */
type Shelf = string

type Pending = { kind: 'meeting'; meeting: Meeting } | { kind: 'move'; meeting: Meeting } | { kind: 'folder'; id: string } | { kind: 'rename'; id: string } | { kind: 'newFolder'; move?: Meeting } | null

export default function Meetings() {
  const router = useRouter()
  const { notetaker, unfinished, refreshUnfinished } = useMeetings()
  const state = useNotetaker()
  const { colors } = useTheme()
  const now = useNow()
  const { repository, dataChanged } = useApp()
  const [search, setSearch] = useState('')
  const [shelf, setShelf] = useState<Shelf>('all')
  const [sheet, setSheet] = useState<Pending>(null)
  const [error, setError] = useState<string | null>(null)
  const { data: folders } = useData((store) => store.meetings.listFolders(), [])
  const folderId = shelf !== 'all' && shelf !== 'pinned' && folders?.some((folder) => folder.id === shelf) ? shelf : null
  const pinnedOnly = shelf === 'pinned'
  const { data: meetings } = useData((store) => store.meetings.listMeetings({ search, folderId, pinned: pinnedOnly }), [search, folderId, pinnedOnly])
  const busy = state.status !== 'idle' && state.meetingId

  const run = (work: () => Promise<unknown>) => {
    setError(null)
    work()
      .catch((failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)))
      .finally(dataChanged)
  }
  const recording = (meeting: Meeting) => meeting.id === state.meetingId && state.status !== 'idle'
  const meetingOptions = (meeting: Meeting): SheetOption[] => [
    {
      label: meeting.pinned ? t('meetings.unpin') : t('meetings.pinToTheTop'),
      icon: 'pin',
      onPress: () => run(() => repository.meetings.updateMeeting(meeting.id, { pinned: !meeting.pinned })),
    },
    { label: t('meetings.moveToFolder'), icon: 'folder', onPress: () => setSheet({ kind: 'move', meeting }) },
    { label: t('meetings.askAboutIt'), icon: 'question', onPress: () => router.push({ pathname: '/meeting/ask', params: { meeting: meeting.id } }) },
    {
      label: t('common.shareAsMarkdown'),
      icon: 'share',
      onPress: () =>
        run(async () => {
          const detail = await repository.meetings.getMeetingDetail(meeting.id)
          if (detail) await shareMeetingMarkdown(detail)
        }),
    },
    ...(recording(meeting)
      ? []
      : [
          {
            label: t('common.delete'),
            icon: 'trash' as const,
            danger: true,
            onPress: () =>
              confirm(t('common.deleteThisMeeting'), t('meetings.itsNotesTranscriptAction'), t('common.delete'), () =>
                run(async () => {
                  await notetaker.deleteMeeting(meeting.id)
                  removeSharedMarkdown(meeting.id)
                }),
              ),
          },
        ]),
  ]
  const moveOptions = (meeting: Meeting): SheetOption[] => [
    { label: t('common.noFolder'), selected: !meeting.folderId, onPress: () => run(() => repository.meetings.updateMeeting(meeting.id, { folderId: null })) },
    ...(folders ?? []).map((folder) => ({
      label: folder.name,
      icon: 'folder' as const,
      selected: folder.id === meeting.folderId,
      onPress: () => run(() => repository.meetings.updateMeeting(meeting.id, { folderId: folder.id })),
    })),
    { label: t('common.newFolderMenu'), icon: 'plus', onPress: () => setSheet({ kind: 'newFolder', move: meeting }) },
  ]
  const folderName = (id: string) => folders?.find((folder) => folder.id === id)?.name ?? ''

  return (
    <Screen topInset title={t('common.meetings')} lead={t('meetings.recordAnInPerson')}>
      {busy ? (
        <Card style={{ padding: spacing.lg, marginBottom: spacing.lg }}>
          <Text style={[type.footnoteStrong, { color: state.status === 'paused' ? colors.warn : colors.bad }]}>
            {state.status === 'paused' ? t('common.paused', { reason: state.pausedReason ?? t('common.microphoneBusy') }) : state.status === 'processing' ? t('meetings.writingUpTheNotes') : t('common.recording')}
            {state.startedAt && state.status !== 'processing' ? `  ${formatDuration(now - state.startedAt)}` : ''}
          </Text>
          <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md }}>
            <Button kind="primary" label={t('common.open')} onPress={() => router.push(`/meeting/${state.meetingId}`)} />
            {state.status !== 'processing' ? <Button kind="danger" icon="stop" label={t('meetings.stop')} onPress={() => void notetaker.stop()} /> : null}
          </View>
        </Card>
      ) : (
        <Button kind="primary" icon="record" label={t('meetings.takeNotesOnA')} onPress={() => router.push('/meeting/new')} style={{ marginBottom: spacing.md }} />
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.lg }}>
        <Button small icon="question" label={t('common.ask')} accessibilityLabel={t('meetings.askAboutAllYour')} onPress={() => router.push('/meeting/ask')} />
        <Button small icon="todo" label={t('common.toDos')} onPress={() => router.push('/todos')} />
        <Button small icon="import" label={t('meetings.import')} accessibilityLabel={t('meetings.importMeetingsFromFiles')} onPress={() => router.push('/meeting/import')} />
      </View>
      {error ? <Notice tone="bad">{error}</Notice> : null}

      {unfinished.map((item) => (
        <Notice
          key={item.meeting.id}
          tone="warn"
          action={
            <View style={{ gap: spacing.xs }}>
              <Button
                small
                kind="primary"
                label={t('common.finish')}
                busy={state.finishing === item.meeting.id}
                disabled={state.finishing !== null || state.status !== 'idle'}
                onPress={() => void notetaker.recover(item.meeting.id).catch(() => {}).finally(refreshUnfinished)}
              />
              <Button
                small
                kind="ghost"
                label={t('meetings.discard')}
                disabled={state.finishing !== null}
                onPress={() =>
                  confirm(t('meetings.discardThisRecording'), t('meetings.whateverWasTranscribedIs'), t('meetings.discard'), () => {
                    void notetaker.discard(item.meeting.id).finally(refreshUnfinished)
                  })
                }
              />
            </View>
          }
        >
          “{item.meeting.title}{t('meetings.wasCutShort')}{formatDuration(item.recordedMs)}{t('meetings.ofAudioIsSaved')}
          {item.transcribedMs > 0 ? t('meetings.ofItTranscribed', { duration: formatDuration(item.transcribedMs) }) : ''}{t('meetings.finishItToGet')}
        </Notice>
      ))}

      <Field placeholder={t('meetings.searchTitlesNotesAnd')} value={search} onChangeText={setSearch} autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" />
      <Chips
        label={t('meetings.folders')}
        value={folderId ?? (pinnedOnly ? 'pinned' : 'all')}
        onChange={(value) => (value === '+' ? setSheet({ kind: 'newFolder' }) : setShelf(value))}
        onLongPress={(value) => value !== 'all' && value !== 'pinned' && value !== '+' && setSheet({ kind: 'folder', id: value })}
        items={[
          { value: 'all', label: t('common.all') },
          { value: 'pinned', label: t('common.pinned'), icon: 'pin' },
          ...(folders ?? []).map((folder) => ({ value: folder.id, label: folder.name, icon: 'folder' as const })),
          { value: '+', label: t('common.folder'), icon: 'plus' },
        ]}
      />

      {meetings === null ? null : meetings.length === 0 ? (
        <Empty
          title={search ? t('common.nothingMatches') : folderId ? t('meetings.noMeetingsInThis') : pinnedOnly ? t('meetings.nothingPinned') : t('meetings.noMeetingsYet')}
          detail={
            search
              ? undefined
              : folderId
                ? t('meetings.longPressAMeeting')
                : pinnedOnly
                  ? t('meetings.longPressAMeeting2')
                  : t('meetings.putThePhoneOn')
          }
        />
      ) : (
        <Section>
          <Card>
            {meetings.map((meeting, index) => (
              <Row
                key={meeting.id}
                icon={meeting.importSource ? 'import' : meeting.calendarEventId ? 'calendar' : 'meeting'}
                label={meeting.title}
                detail={describe(meeting, shelf === 'all' && meeting.folderId ? folderName(meeting.folderId) : null)}
                right={meeting.pinned ? <Icon name="pin" size={14} color={colors.accent} /> : undefined}
                onPress={() => router.push(`/meeting/${meeting.id}`)}
                onLongPress={() => setSheet({ kind: 'meeting', meeting })}
                accessibilityHint={t('meetings.longPressToPin')}
                last={index === meetings.length - 1}
              />
            ))}
          </Card>
        </Section>
      )}

      <ChoiceSheet
        visible={sheet?.kind === 'meeting'}
        onClose={() => setSheet((current) => (current?.kind === 'meeting' ? null : current))}
        title={sheet?.kind === 'meeting' ? sheet.meeting.title : undefined}
        options={sheet?.kind === 'meeting' ? meetingOptions(sheet.meeting) : []}
      />
      <ChoiceSheet
        visible={sheet?.kind === 'move'}
        onClose={() => setSheet((current) => (current?.kind === 'move' ? null : current))}
        title={t('meetings.moveToFolder2')}
        options={sheet?.kind === 'move' ? moveOptions(sheet.meeting) : []}
      />
      <ChoiceSheet
        visible={sheet?.kind === 'folder'}
        onClose={() => setSheet((current) => (current?.kind === 'folder' ? null : current))}
        title={sheet?.kind === 'folder' ? folderName(sheet.id) : undefined}
        options={
          sheet?.kind === 'folder'
            ? [
                { label: t('common.rename'), icon: 'style', onPress: () => setSheet({ kind: 'rename', id: sheet.id }) },
                {
                  label: t('meetings.deleteTheFolder'),
                  detail: t('meetings.itsMeetingsAreKept'),
                  icon: 'trash',
                  danger: true,
                  onPress: () =>
                    run(async () => {
                      await repository.meetings.deleteFolder(sheet.id)
                      setShelf('all')
                    }),
                },
              ]
            : []
        }
      />
      <TextSheet
        visible={sheet?.kind === 'rename'}
        onClose={() => setSheet((current) => (current?.kind === 'rename' ? null : current))}
        title={t('meetings.renameFolder')}
        initial={sheet?.kind === 'rename' ? folderName(sheet.id) : ''}
        action={t('common.save')}
        onSubmit={(name) => {
          if (sheet?.kind === 'rename') run(() => repository.meetings.saveFolder({ id: sheet.id, name }))
        }}
      />
      <TextSheet
        visible={sheet?.kind === 'newFolder'}
        onClose={() => setSheet((current) => (current?.kind === 'newFolder' ? null : current))}
        title={t('common.newFolder')}
        placeholder={t('common.folderName')}
        action={sheet?.kind === 'newFolder' && sheet.move ? t('common.createAndMove') : t('meetings.create')}
        onSubmit={(name) => {
          const move = sheet?.kind === 'newFolder' ? sheet.move : undefined
          run(async () => {
            const folder = await repository.meetings.saveFolder({ name })
            if (move) await repository.meetings.updateMeeting(move.id, { folderId: folder.id })
            else setShelf(folder.id)
          })
        }}
      />
    </Screen>
  )
}

function describe(meeting: Meeting, folder: string | null): string {
  const parts = [formatWhen(meeting.startedAt)]
  if (folder) parts.push(folder)
  if (meeting.endedAt) parts.push(formatDuration(meeting.endedAt - meeting.startedAt))
  if (meeting.status !== 'ready') parts.push(STATUS_LABEL[meeting.status])
  else if (meeting.error) parts.push(t('meetings.needsAttention'))
  return parts.join(' · ')
}
