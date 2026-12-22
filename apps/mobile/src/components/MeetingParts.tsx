import { CHANNEL_LABEL, isGapMarker, speakerName, translationStatus } from '@undertone/core/meetings'
import { translationLanguageName } from '@undertone/core/prompts'
import type { MeetingSegment, MeetingSpeaker, MeetingStatus } from '@undertone/core/types'
import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { formatDuration } from '../lib/format'
import { spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { type } from './ui'
import { t } from '../i18n'

/** The current time for running timers; paused while the app is in the background. */
export { useNow } from './useNow'

export const STATUS_LABEL: Record<MeetingStatus, string> = {
  recording: t('common.recording'),
  processing: t('common.writingUp'),
  ready: t('common.ready'),
  failed: t('meetingParts.failed'),
}

/**
 * "[mm:ss] text" lines; pause markers in grey. A line names its speaker only once voices are told
 * apart (one microphone hears everyone). A translated line shows the translation, with "Original"
 * to see what was said; `awaiting` lines say they are being translated. `onLinePress` makes lines
 * tappable (speaker corrections).
 */
export function Transcript({
  segments,
  partial,
  speakers,
  awaiting,
  onLinePress,
}: {
  segments: readonly MeetingSegment[]
  partial?: string
  speakers?: readonly MeetingSpeaker[]
  awaiting?: ReadonlySet<number>
  onLinePress?(segment: MeetingSegment): void
}) {
  const { colors } = useTheme()
  const [originals, setOriginals] = useState<ReadonlySet<number>>(new Set())
  if (segments.length === 0 && !partial) {
    return <Text style={[type.footnote, { color: colors.inkFaint }]}>{t('meetingParts.nothingTranscribedYet')}</Text>
  }
  const toggle = (id: number) =>
    setOriginals((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  return (
    <View style={{ gap: spacing.sm }}>
      {segments.map((segment) => {
        const gap = isGapMarker(segment.text)
        const named = speakerName(segment, speakers)
        const name = !gap && named !== CHANNEL_LABEL[segment.speaker] ? named : null
        const status = gap ? 'none' : translationStatus(segment)
        const translated = status === 'translated' && segment.translation
        const showOriginal = originals.has(segment.id)
        const toggleLabel = showOriginal
          ? t('meetingParts.showTheTranslation', { language: translationLanguageName(segment.translationLanguage ?? '') })
          : segment.sourceLanguage
            ? t('meetingParts.originalIn', { language: translationLanguageName(segment.sourceLanguage) })
            : t('meetingParts.original')
        const body = (
          <View style={styles.line}>
            <Text style={[type.footnote, styles.stamp, { color: colors.inkFaint }]}>{formatDuration(segment.startMs)}</Text>
            <View style={{ flex: 1 }}>
              {name ? <Text style={[type.footnoteStrong, { color: colors.accent }]}>{name}</Text> : null}
              <Text selectable={!onLinePress} style={[gap ? type.footnote : type.body, { color: gap ? colors.inkFaint : colors.ink, fontStyle: gap ? 'italic' : 'normal' }]}>
                {translated && !showOriginal ? segment.translation : segment.text}
              </Text>
              {translated ? (
                <Pressable onPress={() => toggle(segment.id)} accessibilityRole="button" hitSlop={13} style={{ alignSelf: 'flex-start' }}>
                  <Text style={[type.footnote, { color: colors.inkFaint }]}>
                    {toggleLabel}
                  </Text>
                </Pressable>
              ) : awaiting?.has(segment.id) ? (
                <Text style={[type.footnote, { color: colors.inkFaint, fontStyle: 'italic' }]}>{t('meetingParts.translating')}</Text>
              ) : status === 'unavailable' ? (
                <Text style={[type.footnote, { color: colors.inkFaint }]}>{t('meetingParts.noTranslation')}</Text>
              ) : null}
            </View>
          </View>
        )
        if (!onLinePress || gap) return <View key={segment.id}>{body}</View>
        return (
          <Pressable
            key={segment.id}
            onPress={() => onLinePress(segment)}
            accessibilityRole="button"
            // One element per line for VoiceOver and TalkBack: the time, who spoke and what was said;
            // the Original/translation switch inside it becomes an action on the line.
            accessibilityLabel={
              name
                ? t('meetingParts.lineWithSpeaker', { time: formatDuration(segment.startMs), speaker: name, text: translated && !showOriginal ? translated : segment.text })
                : t('meetingParts.line', { time: formatDuration(segment.startMs), text: translated && !showOriginal ? translated : segment.text })
            }
            accessibilityHint={t('meetingParts.changeWhoSaidThis')}
            accessibilityActions={translated ? [{ name: 'toggleOriginal', label: toggleLabel }] : undefined}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === 'toggleOriginal') toggle(segment.id)
            }}
            style={({ pressed }) => pressed && { backgroundColor: colors.sunken, borderRadius: 6 }}
          >
            {body}
          </Pressable>
        )
      })}
      {partial ? (
        <View style={styles.line}>
          <Text style={[type.footnote, styles.stamp, { color: colors.inkFaint }]}>…</Text>
          <Text accessibilityLiveRegion="polite" style={[type.body, { color: colors.inkSoft, flex: 1, fontStyle: 'italic' }]}>
            {partial}
          </Text>
        </View>
      ) : null}
    </View>
  )
}

/**
 * The generated notes. They are Markdown with a small, known shape (a summary, "## " headings,
 * "- " bullets), drawn here without a Markdown library.
 */
export function NotesText({ markdown }: { markdown: string }) {
  const { colors } = useTheme()
  const blocks = markdown.split('\n').filter((line, index, lines) => line.trim() || (index > 0 && lines[index - 1]?.trim()))
  return (
    <View style={{ gap: spacing.xs }}>
      {blocks.map((line, index) => {
        const text = line.replace(/\*\*(.+?)\*\*/g, '$1').trim()
        if (!text) return <View key={index} style={{ height: spacing.xs }} />
        const heading = /^#{1,6}\s+(.*)$/.exec(text)
        if (heading) {
          return (
            <Text key={index} accessibilityRole="header" style={[type.bodyStrong, { color: colors.ink, marginTop: spacing.sm }]}>
              {heading[1]}
            </Text>
          )
        }
        const bullet = /^(?:[-*•]|\d+[.)])\s+(.*)$/.exec(text)
        if (bullet) {
          return (
            <View key={index} style={styles.bullet}>
              <Text style={[type.body, { color: colors.inkSoft }]}>•</Text>
              <Text selectable style={[type.body, { color: colors.ink, flex: 1 }]}>
                {bullet[1]}
              </Text>
            </View>
          )
        }
        return (
          <Text key={index} selectable style={[type.body, { color: colors.ink }]}>
            {text}
          </Text>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', gap: spacing.md },
  stamp: { width: 52, fontVariant: ['tabular-nums'], paddingTop: 2 },
  bullet: { flexDirection: 'row', gap: spacing.sm, paddingLeft: spacing.xs },
})
