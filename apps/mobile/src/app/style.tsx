import { randomUUID } from 'expo-crypto'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { CATEGORY_LABELS, STYLE_LABELS } from '@undertone/core/defaults'
import { normalizeScope } from '@undertone/core/style'
import type { AppCategory, StyleId, WritingPreference } from '@undertone/core/types'
import { useRouter } from 'expo-router'
import { Button, Card, ChoiceList, Field, Notice, Row, Screen, Section, Segmented, type } from '../components/ui'
import { bubbleAvailable } from '../lib/android/bubble'
import { useApp } from '../state/AppState'
import { radius, spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { t } from '../i18n'

const CATEGORIES = Object.keys(CATEGORY_LABELS) as AppCategory[]
const STYLES = Object.keys(STYLE_LABELS) as StyleId[]
/** The phone edits only the kind-of-app part of a scope; other limits set on the desktop are kept. */
type ScopeChoice = AppCategory | 'all'
const SCOPES: { value: ScopeChoice; label: string }[] = [
  { value: 'all', label: t('style.everywhere') },
  { value: 'personal', label: t('common.personal') },
  { value: 'work', label: t('common.work') },
  { value: 'email', label: t('common.email') },
  { value: 'other', label: t('common.other') },
]

export default function StyleScreen() {
  const { settings, updateSettings } = useApp()
  const { colors } = useTheme()
  const router = useRouter()
  const preferences = settings.preferences
  const save = (next: WritingPreference[]): void => updateSettings({ preferences: next })
  const edit = (id: string, patch: Partial<WritingPreference>): void =>
    save(preferences.map((preference) => (preference.id === id ? { ...preference, ...patch } : preference)))

  return (
    <Screen lead={t('style.howYourWordsAre')}>
      {!settings.cleanup.enabled ? <Notice tone="warn">{t('style.stylesAreAppliedBy')}</Notice> : null}

      <Section title={t('style.dictatingInThisApp')} note={t('style.undertoneCanTSee')}>
        <ChoiceList
          options={CATEGORIES.map((category) => ({ value: category, label: CATEGORY_LABELS[category].label }))}
          value={settings.appDictationCategory}
          onChange={(category) => updateSettings({ appDictationCategory: category })}
        />
      </Section>

      {bubbleAvailable ? (
        <Section title={t('common.bubbleAndKeyboard')} note={t('style.onAndroidTheBubble')}>
          <Card>
            <Row label={t('common.appStyles')} detail={t('style.checkOrChangeWhich')} onPress={() => router.push('/app-styles')} last />
          </Card>
        </Section>
      ) : null}

      <Section title={t('style.rewriting')} note={t('style.polishRewritesTextYou')}>
        <Card>
          <Row label={t('common.polishPrompts')} detail={t('style.shownInMenus', { count: settings.polish.prompts.filter((prompt) => !prompt.hidden).length })} onPress={() => router.push('/polish-prompts')} />
          <Row
            label={t('common.yourWritingVoice')}
            detail={settings.voice.profile ? (settings.voice.applyToDictation ? t('style.usedForMyVoice') : t('style.usedForMyVoice2')) : t('style.notSetUpYet')}
            onPress={() => router.push('/voice')}
            last
          />
        </Card>
      </Section>

      {CATEGORIES.map((category) => (
        <Section key={category} title={CATEGORY_LABELS[category].label} note={CATEGORY_LABELS[category].examples}>
          <View accessibilityRole="radiogroup" accessibilityLabel={CATEGORY_LABELS[category].label} style={{ gap: spacing.sm }}>
            {STYLES.map((style) => {
              const selected = settings.styles[category] === style
              return (
                <Pressable
                  key={style}
                  onPress={() => updateSettings({ styles: { [category]: style } })}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${STYLE_LABELS[style].label}: ${STYLE_LABELS[style].sample}`}
                  style={[
                    styles.option,
                    { backgroundColor: colors.surface, borderColor: selected ? colors.accent : colors.line },
                    selected && { backgroundColor: colors.accentSoft },
                  ]}
                >
                  <Text style={[type.footnoteStrong, { color: selected ? colors.accent : colors.ink }]}>{STYLE_LABELS[style].label}</Text>
                  <Text style={[type.footnote, { color: colors.inkSoft, marginTop: 2 }]}>{STYLE_LABELS[style].sample}</Text>
                </Pressable>
              )
            })}
          </View>
        </Section>
      ))}

      <Section
        title={t('style.standingInstructions')}
        note={t('style.rulesThatAlwaysApply')}
      >
        <View style={{ gap: spacing.md }}>
          {preferences.map((preference) => (
            <Card key={preference.id} style={{ padding: spacing.md }}>
              <Field
                placeholder={t('style.whatShouldItAlways')}
                defaultValue={preference.text}
                onEndEditing={(event) => {
                  const value = event.nativeEvent.text.trim()
                  if (value !== preference.text) edit(preference.id, { text: value })
                }}
                onBlur={(event) => {
                  const value = (event.nativeEvent as unknown as { text?: string }).text?.trim()
                  if (value !== undefined && value !== preference.text) edit(preference.id, { text: value })
                }}
                multiline
                inputStyle={{ minHeight: 60 }}
              />
              <Segmented
                label={t('style.appliesTo')}
                options={SCOPES}
                value={normalizeScope(preference.scope).category ?? 'all'}
                onChange={(choice) => {
                  const { category: _old, ...rest } = normalizeScope(preference.scope)
                  edit(preference.id, { scope: choice === 'all' ? rest : { ...rest, category: choice } })
                }}
              />
              <Button
                small
                kind="ghost"
                icon="trash"
                label={t('common.remove')}
                style={{ alignSelf: 'flex-start', marginTop: spacing.sm }}
                onPress={() => save(preferences.filter((other) => other.id !== preference.id))}
              />
            </Card>
          ))}
          <Button icon="plus" label={t('style.addAnInstruction')} onPress={() => save([...preferences, { id: randomUUID(), text: '', scope: {} }])} />
        </View>
      </Section>
    </Screen>
  )
}

const styles = StyleSheet.create({
  option: { borderWidth: 1.5, borderRadius: radius.md, padding: spacing.md },
})
