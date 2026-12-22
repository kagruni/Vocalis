import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { radius, spacing } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { Icon, type IconName } from './Icon'
import { Button, type } from './ui'
import { t } from '../i18n'

// Bottom sheets for choices and short text: React Native has no cross-platform action sheet, and
// Alert.prompt is iOS-only.

/** A sheet sliding up from the bottom, closed by tapping outside it. */
export function Sheet({
  visible,
  onClose,
  onDismissed,
  title,
  children,
}: {
  visible: boolean
  onClose(): void
  /** iOS: the sheet has finished closing (another sheet can open only then). */
  onDismissed?(): void
  title?: string
  children: ReactNode
}) {
  const { colors } = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} onDismiss={onDismissed} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.fill}>
        <Pressable style={[styles.fill, styles.backdrop]} onPress={onClose} accessibilityLabel={t('sheet.close')} accessibilityRole="button" />
        <View style={[styles.sheet, { backgroundColor: colors.surface, borderColor: colors.line, paddingBottom: insets.bottom + spacing.md }]}>
          <View style={[styles.grabber, { backgroundColor: colors.lineStrong }]} />
          {title ? (
            <Text accessibilityRole="header" style={[type.bodyStrong, { color: colors.ink, paddingHorizontal: spacing.lg, marginBottom: spacing.sm }]}>
              {title}
            </Text>
          ) : null}
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

export interface SheetOption {
  label: string
  detail?: string
  icon?: IconName
  danger?: boolean
  selected?: boolean
  onPress(): void
}

/**
 * A list of actions or choices. Picking one closes the sheet first, and the action runs once it
 * has closed: iOS cannot show a second sheet (a name prompt, say) while the first is still leaving.
 */
export function ChoiceSheet({ visible, onClose, title, options }: { visible: boolean; onClose(): void; title?: string; options: SheetOption[] }) {
  const { colors } = useTheme()
  const pending = useRef<(() => void) | null>(null)
  const runPending = () => {
    const action = pending.current
    pending.current = null
    action?.()
  }
  return (
    <Sheet visible={visible} onClose={onClose} onDismissed={runPending} title={title}>
      <ScrollView style={{ maxHeight: 420 }}>
        {options.map((option, index) => (
          <Pressable
            key={`${option.label}-${index}`}
            accessibilityRole="button"
            accessibilityState={{ selected: !!option.selected }}
            onPress={() => {
              pending.current = option.onPress
              onClose()
              // Only iOS reports the end of the closing animation.
              if (Platform.OS !== 'ios') setTimeout(runPending, 0)
            }}
            style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.sunken }]}
          >
            {option.icon ? <Icon name={option.icon} size={18} color={option.danger ? colors.bad : colors.inkSoft} /> : null}
            <View style={{ flex: 1 }}>
              <Text style={[type.body, { color: option.danger ? colors.bad : colors.ink }]}>{option.label}</Text>
              {option.detail ? <Text style={[type.footnote, { color: colors.inkSoft }]}>{option.detail}</Text> : null}
            </View>
            {option.selected ? <Icon name="check" size={18} color={colors.accent} /> : null}
          </Pressable>
        ))}
      </ScrollView>
    </Sheet>
  )
}

/**
 * A short text answer, such as a name. `suggestions` (people already known, say) are offered
 * below the field and filtered as the user types.
 */
export function TextSheet({
  visible,
  onClose,
  title,
  initial = '',
  placeholder,
  action,
  suggestions = [],
  onSubmit,
}: {
  visible: boolean
  onClose(): void
  title: string
  initial?: string
  placeholder?: string
  action: string
  suggestions?: string[]
  onSubmit(value: string): void
}) {
  const { colors, scheme } = useTheme()
  const [value, setValue] = useState(initial)
  useEffect(() => {
    if (visible) setValue(initial)
  }, [visible, initial])
  const matches = useMemo(() => {
    const query = value.trim().toLowerCase()
    return suggestions.filter((name) => name.toLowerCase() !== query && (!query || name.toLowerCase().includes(query))).slice(0, 6)
  }, [suggestions, value])
  const submit = (text: string) => {
    onClose()
    onSubmit(text)
  }
  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.md }}>
        <TextInput
          autoFocus
          value={value}
          onChangeText={setValue}
          placeholder={placeholder}
          placeholderTextColor={colors.inkFaint}
          keyboardAppearance={scheme}
          returnKeyType="done"
          onSubmitEditing={() => submit(value)}
          accessibilityLabel={title}
          style={[styles.input, { color: colors.ink, backgroundColor: colors.paper, borderColor: colors.control }]}
        />
        {matches.length > 0 ? (
          <View style={styles.chips}>
            {matches.map((name) => (
              <Pressable key={name} onPress={() => submit(name)} accessibilityRole="button" hitSlop={4} style={[styles.chip, { backgroundColor: colors.sunken }]}>
                <Text style={[type.footnoteStrong, { color: colors.ink }]}>{name}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <Button kind="primary" label={action} onPress={() => submit(value)} />
      </View>
    </Sheet>
  )
}

/** Horizontal filter chips, e.g. folders above the meeting list. */
export function Chips<T extends string>({
  items,
  value,
  onChange,
  onLongPress,
  label,
}: {
  items: { value: T; label: string; icon?: IconName }[]
  value: T
  onChange(value: T): void
  onLongPress?(value: T): void
  label: string
}) {
  const { colors } = useTheme()
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityLabel={label} contentContainerStyle={[styles.chips, { flexWrap: 'nowrap' }]} style={{ marginBottom: spacing.md }}>
      {items.map((item) => {
        const selected = item.value === value
        return (
          <Pressable
            key={item.value}
            onPress={() => onChange(item.value)}
            onLongPress={onLongPress ? () => onLongPress(item.value) : undefined}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            hitSlop={4}
            style={[styles.chip, { backgroundColor: selected ? colors.accent : colors.sunken }]}
          >
            {item.icon ? <Icon name={item.icon} size={13} color={selected ? colors.accentInk : colors.inkSoft} /> : null}
            <Text style={[type.footnoteStrong, { color: selected ? colors.accentInk : colors.ink }]}>{item.label}</Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.sm,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  grabber: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: spacing.md },
  option: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, minHeight: 48 },
  input: { borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: spacing.md, paddingVertical: 10, fontSize: 16, minHeight: 44 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: spacing.md, paddingVertical: 7, minHeight: 36, borderRadius: 999 },
})

/** Picks a language to translate into, with a filter; `null` stops translating. */
export function LanguageSheet({
  visible,
  onClose,
  languages,
  current,
  onPick,
}: {
  visible: boolean
  onClose(): void
  languages: readonly { code: string; label: string }[]
  current: string | null
  onPick(code: string | null): void
}) {
  const { colors, scheme } = useTheme()
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (visible) setQuery('')
  }, [visible])
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? languages.filter((language) => language.label.toLowerCase().includes(needle) || language.code === needle) : languages
  }, [languages, query])
  const pick = (code: string | null) => {
    onClose()
    onPick(code)
  }
  return (
    <Sheet visible={visible} onClose={onClose} title={t('sheet.translateTheTranscriptInto')}>
      <View style={{ paddingHorizontal: spacing.lg, marginBottom: spacing.sm }}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('sheet.searchLanguages')}
          placeholderTextColor={colors.inkFaint}
          keyboardAppearance={scheme}
          autoCorrect={false}
          accessibilityLabel={t('sheet.searchLanguages')}
          style={[styles.input, { color: colors.ink, backgroundColor: colors.paper, borderColor: colors.control }]}
        />
      </View>
      <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
        {current && !query ? (
          <Pressable accessibilityRole="button" onPress={() => pick(null)} style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.sunken }]}>
            <Icon name="close" size={18} color={colors.inkSoft} />
            <Text style={[type.body, { color: colors.ink, flex: 1 }]}>{t('sheet.stopTranslating')}</Text>
          </Pressable>
        ) : null}
        {shown.map((language) => (
          <Pressable
            key={language.code}
            accessibilityRole="radio"
            accessibilityState={{ selected: language.code === current }}
            onPress={() => pick(language.code)}
            style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.sunken }]}
          >
            <Text style={[type.body, { color: colors.ink, flex: 1 }]}>{language.label}</Text>
            {language.code === current ? <Icon name="check" size={18} color={colors.accent} /> : null}
          </Pressable>
        ))}
      </ScrollView>
    </Sheet>
  )
}
