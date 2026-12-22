import { useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Linking, Text, View } from 'react-native'
import type { CalendarEvent } from '@undertone/core/types'
import { useMicrophoneAccess } from '../../components/DictationPanel'
import { Button, Card, Field, Notice, Screen, type } from '../../components/ui'
import { currentCalendarEvent, findCalendarEvent } from '../../lib/meetings/calendar'
import { useApp, useDictationPhase } from '../../state/AppState'
import { useMeetings, useNotetaker } from '../../state/Meetings'
import { spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import { t } from '../../i18n'

/**
 * Starting a meeting: what it will be filed under (the calendar event happening now, or the one a
 * "Take notes?" reminder named), an optional title, and Start. Opened from the Meetings tab, Home
 * and `undertone://meeting/new?event=<id>`.
 */
export default function NewMeeting() {
  const { event: eventId } = useLocalSearchParams<{ event?: string }>()
  const router = useRouter()
  const { settings, keys } = useApp()
  const dictationPhase = useDictationPhase()
  const { notetaker } = useMeetings()
  const state = useNotetaker()
  const { colors } = useTheme()
  const [access, requestAccess] = useMicrophoneAccess()
  const [event, setEvent] = useState<CalendarEvent | null>(null)
  const [title, setTitle] = useState('')
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!settings.meetings.calendar) return
    let live = true
    void (eventId ? findCalendarEvent(eventId) : currentCalendarEvent()).then((found) => live && setEvent(found))
    return () => {
      live = false
    }
  }, [eventId, settings.meetings.calendar])

  // Already recording (e.g. a reminder tapped mid-meeting): go to that meeting instead.
  useEffect(() => {
    if (state.status !== 'idle' && state.meetingId && !starting) router.replace(`/meeting/${state.meetingId}`)
  }, [state.status, state.meetingId, starting, router])

  const needsKey = !keys.transcription && settings.transcription.provider !== 'custom'
  const dictating = dictationPhase === 'starting' || dictationPhase === 'listening' || dictationPhase === 'processing'

  const start = async () => {
    setError(null)
    const granted = access === 'granted' || (access === 'ask' && (await requestAccess()) === 'granted')
    if (!granted) return
    setStarting(true)
    try {
      const meeting = await notetaker.start({ title: title.trim() || undefined, calendarEventId: event?.id })
      router.replace(`/meeting/${meeting.id}`)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      setStarting(false)
    }
  }

  return (
    <Screen>
      {needsKey ? (
        <Notice tone="warn" action={<Button small label={t('common.addKey')} onPress={() => router.push('/providers')} />}>
          {t('meetingNew.addASpeechTo')}
        </Notice>
      ) : null}
      {access === 'blocked' ? (
        <Notice tone="warn" action={<Button small label={t('common.openSettings')} onPress={() => void Linking.openSettings()} />}>
          {t('meetingNew.undertoneCanTUse')}
        </Notice>
      ) : null}
      {access === 'unavailable' ? <Notice tone="warn">{t('meetingNew.recordingIsnTAvailable')}</Notice> : null}
      {dictating ? <Notice tone="info">{t('meetingNew.finishTheDictationIn')}</Notice> : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}

      {event ? (
        <Card style={{ padding: spacing.lg, marginBottom: spacing.lg }}>
          <Text style={[type.footnoteStrong, { color: colors.inkSoft }]}>{t('meetingNew.filedUnder')}</Text>
          <Text style={[type.bodyStrong, { color: colors.ink, marginTop: spacing.xs }]}>{event.title}</Text>
          <Text style={[type.footnote, { color: colors.inkSoft }]}>
            {new Date(event.startAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}–
            {new Date(event.endAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
            {event.location ? ` · ${event.location}` : ''}
            {event.attendees.length > 0 ? t('meetingNew.invited', { count: event.attendees.length }) : ''}
          </Text>
        </Card>
      ) : null}

      <Field
        label={t('common.title')}
        placeholder={event ? event.title : t('meetingNew.leaveEmptyAndThe')}
        value={title}
        onChangeText={setTitle}
        returnKeyType="done"
      />

      <Button
        kind="primary"
        icon="record"
        label={t('meetingNew.startRecording')}
        busy={starting}
        disabled={needsKey || dictating || access === 'blocked' || access === 'unavailable' || state.finishing !== null}
        onPress={() => void start()}
      />
      <View style={{ marginTop: spacing.lg, gap: spacing.sm }}>
        <Text style={[type.footnote, { color: colors.inkFaint }]}>{t('meetingNew.putThePhoneWhere')}</Text>
        {!settings.meetings.calendar ? (
          <Button small kind="ghost" icon="calendar" label={t('meetingNew.fileMeetingsUnderCalendar')} onPress={() => router.push('/meeting-settings')} />
        ) : null}
      </View>
    </Screen>
  )
}
