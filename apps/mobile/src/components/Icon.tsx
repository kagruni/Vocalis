import { SymbolView, type SymbolViewProps } from 'expo-symbols'
import type { ColorValue } from 'react-native'

/** SF Symbols on iOS, Material Symbols on Android and the web. */
const ICONS = {
  home: { ios: 'house.fill', android: 'home', web: 'home' },
  history: { ios: 'clock.arrow.circlepath', android: 'history', web: 'history' },
  notes: { ios: 'note.text', android: 'sticky_note_2', web: 'sticky_note_2' },
  personalize: { ios: 'textformat', android: 'match_case', web: 'match_case' },
  settings: { ios: 'gearshape.fill', android: 'settings', web: 'settings' },
  mic: { ios: 'mic.fill', android: 'mic', web: 'mic' },
  stop: { ios: 'stop.fill', android: 'stop', web: 'stop' },
  close: { ios: 'xmark', android: 'close', web: 'close' },
  copy: { ios: 'doc.on.doc', android: 'content_copy', web: 'content_copy' },
  share: { ios: 'square.and.arrow.up', android: 'share', web: 'share' },
  trash: { ios: 'trash', android: 'delete', web: 'delete' },
  retry: { ios: 'arrow.clockwise', android: 'refresh', web: 'refresh' },
  chevron: { ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' },
  plus: { ios: 'plus', android: 'add', web: 'add' },
  check: { ios: 'checkmark.circle.fill', android: 'check_circle', web: 'check_circle' },
  warning: { ios: 'exclamationmark.triangle.fill', android: 'warning', web: 'warning' },
  book: { ios: 'character.book.closed', android: 'dictionary', web: 'dictionary' },
  snippet: { ios: 'text.badge.plus', android: 'short_text', web: 'short_text' },
  style: { ios: 'paintbrush', android: 'brush', web: 'brush' },
  key: { ios: 'key.fill', android: 'key', web: 'key' },
  lock: { ios: 'lock.fill', android: 'lock', web: 'lock' },
  search: { ios: 'magnifyingglass', android: 'search', web: 'search' },
  flame: { ios: 'flame.fill', android: 'local_fire_department', web: 'local_fire_department' },
  speed: { ios: 'gauge.with.dots.needle.67percent', android: 'speed', web: 'speed' },
  words: { ios: 'text.alignleft', android: 'notes', web: 'notes' },
  wand: { ios: 'wand.and.stars', android: 'auto_fix_high', web: 'auto_fix_high' },
  sparkles: { ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' },
  question: { ios: 'questionmark.bubble', android: 'contact_support', web: 'contact_support' },
  clipboard: { ios: 'doc.on.clipboard', android: 'content_paste', web: 'content_paste' },
  undo: { ios: 'arrow.uturn.backward', android: 'undo', web: 'undo' },
  meeting: { ios: 'person.2.wave.2.fill', android: 'groups', web: 'groups' },
  calendar: { ios: 'calendar', android: 'calendar_month', web: 'calendar_month' },
  pause: { ios: 'pause.fill', android: 'pause', web: 'pause' },
  record: { ios: 'record.circle', android: 'radio_button_checked', web: 'radio_button_checked' },
  circle: { ios: 'circle', android: 'radio_button_unchecked', web: 'radio_button_unchecked' },
  pin: { ios: 'pin.fill', android: 'push_pin', web: 'push_pin' },
  folder: { ios: 'folder', android: 'folder', web: 'folder' },
  import: { ios: 'square.and.arrow.down', android: 'download', web: 'download' },
  translate: { ios: 'character.bubble', android: 'translate', web: 'translate' },
  todo: { ios: 'checklist', android: 'checklist', web: 'checklist' },
  person: { ios: 'person.fill', android: 'person', web: 'person' },
  more: { ios: 'ellipsis.circle', android: 'more_horiz', web: 'more_horiz' },
} as const satisfies Record<string, Extract<SymbolViewProps['name'], object>>

export type IconName = keyof typeof ICONS

export function Icon({ name, size = 20, color }: { name: IconName; size?: number; color: ColorValue }) {
  return <SymbolView name={ICONS[name]} size={size} tintColor={color} resizeMode="scaleAspectFit" style={{ width: size, height: size }} />
}
