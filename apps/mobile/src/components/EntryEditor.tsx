import { useState } from 'react'
import { View } from 'react-native'
import { describeError } from '@undertone/core/providers'
import { spacing } from '../theme/colors'
import { Button, Card, Field, Notice } from './ui'
import { t } from '../i18n'

export interface EntryField {
  key: string
  label: string
  placeholder: string
  multiline?: boolean
  hint?: string
}

/** A small add-or-edit form for one row: dictionary words and snippets. */
export function EntryEditor({
  fields,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  fields: EntryField[]
  initial: Record<string, string>
  submitLabel: string
  onSubmit(values: Record<string, string>): Promise<void>
  onCancel?(): void
}) {
  const [values, setValues] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await onSubmit(values)
      setValues(Object.fromEntries(fields.map((field) => [field.key, ''])))
    } catch (failure) {
      setError(describeError(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card style={{ padding: spacing.lg }}>
      {fields.map((field) => (
        <Field
          key={field.key}
          label={field.label}
          placeholder={field.placeholder}
          hint={field.hint}
          value={values[field.key] ?? ''}
          onChangeText={(value) => setValues((current) => ({ ...current, [field.key]: value }))}
          multiline={field.multiline}
          autoCorrect={false}
          autoCapitalize="none"
        />
      ))}
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <Button kind="primary" label={submitLabel} busy={busy} onPress={() => void submit()} />
        {onCancel ? <Button label={t('common.cancel')} onPress={onCancel} /> : null}
      </View>
    </Card>
  )
}
