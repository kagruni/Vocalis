import { describe, expect, it } from 'vitest'
import { hasPrintableKey, shortcutLabels, sortShortcut } from '@shared/keys'

describe('keys', () => {
  it('orders modifiers before other keys', () => {
    expect(sortShortcut(['KeyV', 'MetaLeft', 'ControlLeft'])).toEqual(['ControlLeft', 'MetaLeft', 'KeyV'])
    expect(sortShortcut(['Space', 'Fn', 'Fn'])).toEqual(['Fn', 'Space'])
  })

  it('labels keys per platform', () => {
    expect(shortcutLabels(['AltRight', 'MetaRight'], 'darwin')).toEqual(['Right ⌥', 'Right ⌘'])
    expect(shortcutLabels(['ControlLeft', 'MetaLeft', 'KeyV'], 'win32')).toEqual(['Ctrl', 'Win', 'V'])
  })

  it('knows which chords would type into the focused app', () => {
    expect(hasPrintableKey(['AltRight'])).toBe(false)
    expect(hasPrintableKey(['Fn', 'F5'])).toBe(false)
    expect(hasPrintableKey(['AltRight', 'Space'])).toBe(true)
  })
})
