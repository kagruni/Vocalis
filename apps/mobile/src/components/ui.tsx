import { useEffect, useMemo, type ReactNode } from 'react'
import {
  AccessibilityInfo,
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { radius, spacing, type Palette } from '../theme/colors'
import { useTheme } from '../theme/ThemeProvider'
import { Icon, type IconName } from './Icon'

export function useStyles<T>(make: (colors: Palette) => T): T {
  const { colors } = useTheme()
  return useMemo(() => make(colors), [colors, make])
}

/** A scrolling page on the paper background, with an optional large title and lead line. */
export function Screen({
  title,
  lead,
  children,
  footer,
  scroll = true,
  topInset = false,
}: {
  title?: string
  lead?: string
  children: ReactNode
  footer?: ReactNode
  scroll?: boolean
  /** Pad for the status bar, on screens without a navigation header. */
  topInset?: boolean
}) {
  const { colors } = useTheme()
  const insets = useSafeAreaInsets()
  // A lead without a title sits under the navigation header's own title.
  const header =
    title || lead ? (
      <View style={{ marginBottom: spacing.lg }}>
        {title ? (
          <Text accessibilityRole="header" style={[type.largeTitle, { color: colors.ink }]}>
            {title}
          </Text>
        ) : null}
        {lead ? <Text style={[type.body, { color: colors.inkSoft, marginTop: title ? spacing.xs : 0 }]}>{lead}</Text> : null}
      </View>
    ) : null
  const padding = { paddingTop: (topInset ? insets.top : 0) + spacing.lg, paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl }
  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      {scroll ? (
        <ScrollView contentContainerStyle={[padding, styles.content]} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
          {header}
          {children}
        </ScrollView>
      ) : (
        <View style={[padding, styles.content, { flex: 1 }]}>
          {header}
          {children}
        </View>
      )}
      {footer}
    </View>
  )
}

export function Section({ title, note, children, style }: { title?: string; note?: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme()
  return (
    <View style={[{ marginBottom: spacing.xl }, style]}>
      {title ? <Text style={[type.sectionTitle, { color: colors.inkSoft }]}>{title}</Text> : null}
      {note ? <Text style={[type.footnote, { color: colors.inkFaint, marginBottom: spacing.sm }]}>{note}</Text> : null}
      {children}
    </View>
  )
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme()
  return <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.line }, style]}>{children}</View>
}

/** A tappable or static line inside a card. */
export function Row({
  label,
  detail,
  icon,
  onPress,
  onLongPress,
  right,
  last,
  accessibilityHint,
}: {
  label: string
  detail?: string | null
  icon?: IconName
  onPress?: () => void
  onLongPress?: () => void
  right?: ReactNode
  last?: boolean
  accessibilityHint?: string
}) {
  const { colors } = useTheme()
  const body = (
    <View style={[styles.row, !last && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth }]}>
      {icon ? (
        <View style={[styles.rowIcon, { backgroundColor: colors.accentSoft }]}>
          <Icon name={icon} size={16} color={colors.accent} />
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <Text style={[type.body, { color: colors.ink }]}>{label}</Text>
        {detail ? (
          <Text style={[type.footnote, { color: colors.inkSoft, marginTop: 2 }]} numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
      {right}
      {onPress && !right ? <Icon name="chevron" size={14} color={colors.inkFaint} /> : null}
    </View>
  )
  if (!onPress) return body
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => pressed && { backgroundColor: colors.sunken }}
    >
      {body}
    </Pressable>
  )
}

export function ToggleRow({
  label,
  detail,
  value,
  onChange,
  last,
}: {
  label: string
  detail?: string
  value: boolean
  onChange(value: boolean): void
  last?: boolean
}) {
  const { colors } = useTheme()
  return (
    <Row
      label={label}
      detail={detail}
      last={last}
      right={
        <Switch
          value={value}
          onValueChange={onChange}
          accessibilityLabel={label}
          trackColor={{ true: colors.accent, false: colors.control }}
          thumbColor={colors.surface}
          ios_backgroundColor={colors.control}
        />
      }
    />
  )
}

type ButtonKind = 'primary' | 'secondary' | 'danger' | 'ghost'

export function Button({
  label,
  onPress,
  kind = 'secondary',
  icon,
  disabled,
  busy,
  small,
  style,
  accessibilityLabel,
}: {
  label: string
  onPress(): void
  kind?: ButtonKind
  icon?: IconName
  disabled?: boolean
  busy?: boolean
  small?: boolean
  style?: StyleProp<ViewStyle>
  accessibilityLabel?: string
}) {
  const { colors } = useTheme()
  const palette: Record<ButtonKind, { background: string; text: string; border: string }> = {
    primary: { background: colors.accent, text: colors.accentInk, border: colors.accent },
    secondary: { background: colors.surface, text: colors.ink, border: colors.lineStrong },
    danger: { background: colors.surface, text: colors.bad, border: colors.lineStrong },
    ghost: { background: 'transparent', text: colors.accent, border: 'transparent' },
  }
  const look = palette[kind]
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      // Small buttons are drawn 34 high; the touch target is still 44.
      hitSlop={small ? 5 : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!(disabled || busy), busy: !!busy }}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        { backgroundColor: look.background, borderColor: look.border, opacity: disabled ? 0.45 : pressed ? 0.75 : 1 },
        style,
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={look.text} /> : icon ? <Icon name={icon} size={small ? 14 : 16} color={look.text} /> : null}
      <Text style={[small ? type.footnoteStrong : type.bodyStrong, { color: look.text }]}>{label}</Text>
    </Pressable>
  )
}

export function Field({
  label,
  hint,
  style,
  inputStyle,
  ...input
}: TextInputProps & { label?: string; hint?: string; style?: StyleProp<ViewStyle>; inputStyle?: StyleProp<TextStyle> }) {
  const { colors, scheme } = useTheme()
  return (
    <View style={[{ marginBottom: spacing.md }, style]}>
      {label ? <Text style={[type.footnoteStrong, { color: colors.inkSoft, marginBottom: spacing.xs }]}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={colors.inkFaint}
        keyboardAppearance={scheme}
        accessibilityLabel={label ?? input.placeholder}
        {...input}
        style={[
          styles.input,
          input.multiline && styles.inputMultiline,
          { color: colors.ink, backgroundColor: colors.surface, borderColor: colors.control },
          inputStyle,
        ]}
      />
      {hint ? <Text style={[type.footnote, { color: colors.inkFaint, marginTop: spacing.xs }]}>{hint}</Text> : null}
    </View>
  )
}

/** A row of mutually exclusive choices. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[]
  value: T
  onChange(value: T): void
  label: string
}) {
  const { colors } = useTheme()
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segmented, { backgroundColor: colors.sunken }]}>
      {options.map((option) => {
        const selected = option.value === value
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={option.label}
            hitSlop={{ top: 3, bottom: 3 }}
            style={[styles.segment, selected && { backgroundColor: colors.surface, borderColor: colors.line }]}
          >
            <Text style={[type.footnoteStrong, { color: selected ? colors.ink : colors.inkSoft }]} numberOfLines={1}>
              {option.label}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

/** A choice from a short list, as a card of rows with a check on the selected one. */
export function ChoiceList<T extends string | number | null>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; detail?: string }[]
  value: T
  onChange(value: T): void
}) {
  const { colors } = useTheme()
  return (
    <Card>
      {options.map((option, index) => (
        <Pressable
          key={String(option.value)}
          onPress={() => onChange(option.value)}
          accessibilityRole="radio"
          accessibilityState={{ selected: option.value === value }}
          style={({ pressed }) => pressed && { backgroundColor: colors.sunken }}
        >
          <View style={[styles.row, index < options.length - 1 && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth }]}>
            <View style={{ flex: 1 }}>
              <Text style={[type.body, { color: colors.ink }]}>{option.label}</Text>
              {option.detail ? <Text style={[type.footnote, { color: colors.inkSoft, marginTop: 2 }]}>{option.detail}</Text> : null}
            </View>
            {option.value === value ? <Icon name="check" size={18} color={colors.accent} /> : null}
          </View>
        </Pressable>
      ))}
    </Card>
  )
}

export function Notice({ tone = 'info', children, action }: { tone?: 'info' | 'warn' | 'bad' | 'good'; children: ReactNode; action?: ReactNode }) {
  const { colors } = useTheme()
  const look = {
    info: { background: colors.sunken, text: colors.inkSoft },
    warn: { background: colors.warnSoft, text: colors.warn },
    bad: { background: colors.badSoft, text: colors.bad },
    good: { background: colors.goodSoft, text: colors.good },
  }[tone]
  // A problem is read out when it appears: Android through the live region, iOS (which has no
  // live regions) through an announcement.
  const announcement = tone === 'bad' && typeof children === 'string' ? children : null
  useEffect(() => {
    if (announcement && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(announcement)
  }, [announcement])
  return (
    <View
      style={[styles.notice, { backgroundColor: look.background }]}
      accessibilityRole={tone === 'bad' ? 'alert' : undefined}
      accessibilityLiveRegion={tone === 'bad' ? 'assertive' : tone === 'warn' ? 'polite' : 'none'}
    >
      <Text style={[type.footnote, { color: look.text, flex: 1 }]}>{children}</Text>
      {action}
    </View>
  )
}

export function Empty({ title, detail }: { title: string; detail?: string }) {
  const { colors } = useTheme()
  return (
    <View style={styles.empty}>
      <Text style={[type.bodyStrong, { color: colors.inkSoft, textAlign: 'center' }]}>{title}</Text>
      {detail ? <Text style={[type.footnote, { color: colors.inkFaint, textAlign: 'center', marginTop: spacing.xs }]}>{detail}</Text> : null}
    </View>
  )
}

export function Label({ children, tone = 'soft', style }: { children: ReactNode; tone?: 'ink' | 'soft' | 'faint'; style?: StyleProp<TextStyle> }) {
  const { colors } = useTheme()
  const color = tone === 'ink' ? colors.ink : tone === 'soft' ? colors.inkSoft : colors.inkFaint
  return <Text style={[type.footnote, { color }, style]}>{children}</Text>
}

export const type = StyleSheet.create({
  largeTitle: { fontSize: 30, fontWeight: '700', letterSpacing: -0.4 },
  title: { fontSize: 22, fontWeight: '700' },
  sectionTitle: { fontSize: 13, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: spacing.sm },
  body: { fontSize: 16, lineHeight: 22 },
  bodyStrong: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  footnote: { fontSize: 13, lineHeight: 18 },
  footnoteStrong: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  stat: { fontSize: 26, fontWeight: '700', letterSpacing: -0.3 },
})

const styles = StyleSheet.create({
  content: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  card: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, minHeight: 48 },
  rowIcon: { width: 28, height: 28, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  buttonSmall: { minHeight: 34, paddingHorizontal: spacing.md, borderRadius: radius.sm },
  input: { borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: spacing.md, paddingVertical: 10, fontSize: 16, minHeight: 44 },
  inputMultiline: { minHeight: 96, textAlignVertical: 'top' },
  segmented: { flexDirection: 'row', borderRadius: radius.sm, padding: 3, gap: 3 },
  segment: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 40, paddingVertical: 7, paddingHorizontal: 6, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: 'transparent' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md },
  empty: { paddingVertical: spacing.xxl, paddingHorizontal: spacing.lg },
})
