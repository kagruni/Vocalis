import * as Clipboard from 'expo-clipboard'
import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Share, StyleSheet, Text, View } from 'react-native'
import type { HistoryEntry } from '@undertone/core/types'
import { Button, Card, Empty, Field, Notice, Screen, Section, type } from '../../components/ui'
import { confirm } from '../../lib/confirm'
import { formatDuration, formatWhen } from '../../lib/format'
import { RETENTION_CHOICES } from '../../lib/settings'
import { useApp, useData, useDictationPhase } from '../../state/AppState'
import { spacing } from '../../theme/colors'
import { useTheme } from '../../theme/ThemeProvider'
import { plural, t } from '../../i18n'

const PAGE = 50

export default function History() {
  const { settings, repository, dataChanged } = useApp()
  const router = useRouter()
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const { data: entries } = useData((store) => store.listHistory({ search, limit }), [search, limit])
  const retention = RETENTION_CHOICES.find((choice) => choice.days === settings.history.retentionDays)?.label ?? t('choices.forever')

  return (
    <Screen topInset title={t('common.history')} lead={t('history.everyDictationNewestFirst')}>
      {!settings.history.enabled ? (
        <Notice tone="info" action={<Button small label={t('history.change')} onPress={() => router.push('/settings')} />}>
          {t('history.historyIsOffOnly')}
        </Notice>
      ) : null}
      <Field placeholder={t('history.searchYourDictations')} value={search} onChangeText={setSearch} autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" />

      {entries === null ? null : entries.length === 0 ? (
        <Empty title={search ? t('common.nothingMatches') : t('history.noDictationsYet')} detail={search ? undefined : t('history.dictateFromHomeAnd')} />
      ) : (
        <View style={{ gap: spacing.md }}>
          {entries.map((entry) => (
            <Entry key={entry.id} entry={entry} />
          ))}
          {entries.length >= limit ? <Button label={t('history.showMore')} onPress={() => setLimit(limit + PAGE)} /> : null}
        </View>
      )}

      <Section title={t('history.keepingHistory')} style={{ marginTop: spacing.xxl }} note={t('history.keptFor', { period: retention.toLowerCase() })}>
        <Button
          kind="danger"
          icon="trash"
          label={t('history.clearAllHistory')}
          onPress={() =>
            confirm(t('history.clearAllHistory2'), t('history.everyDictationIsDeleted'), t('common.clear'), () => {
              void repository.clearHistory().then(dataChanged)
            })
          }
        />
      </Section>
    </Screen>
  )
}

function Entry({ entry }: { entry: HistoryEntry }) {
  const { colors } = useTheme()
  const { repository, dataChanged, dictation } = useApp()
  const dictationPhase = useDictationPhase()
  const [copied, setCopied] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const failed = entry.status === 'error'
  const kept = entry.text.trim() !== ''

  return (
    <Card style={{ padding: spacing.lg }}>
      <View style={styles.meta}>
        <Text style={[type.footnote, { color: colors.inkFaint }]}>
          {formatWhen(entry.createdAt)} · {formatDuration(entry.durationMs)}
          {failed ? '' : plural(entry.wordCount, 'history.word', 'history.words')}
        </Text>
      </View>
      {failed ? (
        <Notice tone="bad">{entry.warning ?? t('history.thisDictationFailed')}</Notice>
      ) : kept ? (
        <Text selectable style={[type.body, { color: colors.ink }]}>
          {entry.text}
        </Text>
      ) : (
        <Text style={[type.body, { color: colors.inkFaint, fontStyle: 'italic' }]}>{t('history.textNotKept')}</Text>
      )}
      {!failed && entry.warning ? (
        <Text style={[type.footnote, { color: colors.warn, marginTop: spacing.sm }]}>{entry.warning}</Text>
      ) : null}
      {kept && entry.rawText && entry.rawText.trim() !== entry.text.trim() ? (
        <Text style={[type.footnote, { color: colors.inkFaint, marginTop: spacing.sm }]} numberOfLines={3}>
          {t('history.heard', { rawText: entry.rawText })}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {failed ? (
          <Button
            small
            kind="primary"
            icon="retry"
            label={t('history.retry')}
            busy={retrying}
            disabled={dictation.busy || dictationPhase === 'listening'}
            onPress={() => {
              setRetrying(true)
              void dictation.retryHistory(entry).finally(() => setRetrying(false))
            }}
          />
        ) : null}
        {kept ? (
          <>
            <Button small icon="copy" label={copied ? t('history.copied') : t('common.copy')} onPress={() => void Clipboard.setStringAsync(entry.text).then(() => setCopied(true))} />
            <Button small icon="share" label={t('common.share')} onPress={() => void Share.share({ message: entry.text })} />
          </>
        ) : null}
        <Button
          small
          kind="ghost"
          icon="trash"
          label={t('common.delete')}
          accessibilityLabel={t('history.deleteThisDictation')}
          onPress={() => void repository.deleteHistory(entry.id).then(dataChanged)}
        />
      </View>
    </Card>
  )
}

const styles = StyleSheet.create({
  meta: { marginBottom: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
})
