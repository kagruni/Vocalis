import { randomUUID } from 'expo-crypto'
import { View } from 'react-native'
import { MAX_POLISH_PROMPTS } from '@undertone/core/defaults'
import type { PolishPrompt } from '@undertone/core/types'
import { Button, Card, Field, Notice, Screen, Section, ToggleRow } from '../components/ui'
import { confirm } from '../lib/confirm'
import { useApp } from '../state/AppState'
import { spacing } from '../theme/colors'
import { t } from '../i18n'

/**
 * The saved polish prompts: what Polish offers in the app, the iOS keyboard, the Android bubble
 * and keyboard, and the share sheet. "My voice" is built in: it can be hidden, not deleted.
 */
export default function PolishPromptsScreen() {
  const { settings, updateSettings } = useApp()
  const prompts = settings.polish.prompts
  const save = (next: PolishPrompt[]): void => updateSettings({ polish: { prompts: next } })
  const edit = (id: string, patch: Partial<PolishPrompt>): void => save(prompts.map((prompt) => (prompt.id === id ? { ...prompt, ...patch } : prompt)))
  const move = (index: number, by: number): void => {
    const next = [...prompts]
    const [item] = next.splice(index, 1)
    if (!item) return
    next.splice(Math.max(0, Math.min(next.length, index + by)), 0, item)
    save(next)
  }

  return (
    <Screen lead={t('polishPrompts.rewritesYouCanRun')}>
      {!settings.cleanup.enabled ? <Notice tone="warn">{t('polishPrompts.polishUsesTheCleanup')}</Notice> : null}
      <Section>
        <View style={{ gap: spacing.md }}>
          {prompts.map((prompt, index) => (
            <Card key={prompt.id} style={{ padding: spacing.md }}>
              <Field
                label={t('polishPrompts.name')}
                defaultValue={prompt.name}
                editable={prompt.builtin !== 'voice'}
                onEndEditing={(event) => {
                  const value = event.nativeEvent.text.trim()
                  if (value && value !== prompt.name) edit(prompt.id, { name: value })
                }}
              />
              <Field
                label={prompt.builtin === 'voice' ? t('polishPrompts.instructionUsesYourWriting') : t('polishPrompts.instruction')}
                defaultValue={prompt.instruction}
                multiline
                inputStyle={{ minHeight: 70 }}
                onEndEditing={(event) => {
                  const value = event.nativeEvent.text.trim()
                  if (value && value !== prompt.instruction) edit(prompt.id, { instruction: value })
                }}
              />
              <ToggleRow label={t('polishPrompts.showInMenus')} value={!prompt.hidden} onChange={(shown) => edit(prompt.id, { hidden: !shown })} last />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
                {index > 0 ? <Button small kind="ghost" label={t('polishPrompts.moveUp')} onPress={() => move(index, -1)} /> : null}
                {index < prompts.length - 1 ? <Button small kind="ghost" label={t('polishPrompts.moveDown')} onPress={() => move(index, 1)} /> : null}
                {prompt.builtin !== 'voice' ? (
                  <Button
                    small
                    kind="ghost"
                    icon="trash"
                    label={t('common.delete')}
                    onPress={() => confirm(t('polishPrompts.deleteThisPrompt'), prompt.name, t('common.delete'), () => save(prompts.filter((other) => other.id !== prompt.id)))}
                  />
                ) : null}
              </View>
            </Card>
          ))}
          {prompts.length < MAX_POLISH_PROMPTS ? (
            <Button
              icon="plus"
              label={t('polishPrompts.addAPrompt')}
              onPress={() => save([...prompts, { id: randomUUID(), name: t('polishPrompts.newPrompt'), instruction: t('polishPrompts.rewriteThisSoIt'), shortcut: [] }])}
            />
          ) : (
            <Notice tone="info">{t('polishPrompts.youHaveTheMost', { MAX_POLISH_PROMPTS })}</Notice>
          )}
        </View>
      </Section>
    </Screen>
  )
}
