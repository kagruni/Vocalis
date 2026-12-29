import { describe, expect, it } from 'vitest'
import { ShortcutEngine, type ShortcutBindings } from '@shared/shortcutEngine'

const BINDINGS: ShortcutBindings = {
  pushToTalk: ['AltRight'],
  handsFree: ['AltRight', 'Space'],
  commandMode: ['AltRight', 'MetaRight'],
  pasteLast: ['ControlLeft', 'MetaLeft', 'KeyV'],
  cancel: ['Escape'],
}

function setup(bindings: ShortcutBindings = BINDINGS, tapOnly: string[] = []) {
  const events: string[] = []
  let time = 0
  const engine = new ShortcutEngine(
    bindings,
    {
      onActivate: (action) => events.push(`+${action}`),
      onRelease: (action) => events.push(`-${action}`),
      onArm: (action) => events.push(`~${action}`),
      onForeignKey: (code) => events.push(`?${code}`),
    },
    new Set(tapOnly),
    () => time,
  )
  return { engine, events, advance: (ms: number) => (time += ms) }
}

describe('ShortcutEngine', () => {
  it('activates a single-key chord on press and releases it on key-up', () => {
    const { engine, events } = setup()
    engine.keyDown('AltRight')
    engine.keyUp('AltRight')
    expect(events).toEqual(['+pushToTalk', '-pushToTalk'])
  })

  it('ignores auto-repeat', () => {
    const { engine, events } = setup()
    engine.keyDown('AltRight')
    engine.keyDown('AltRight')
    engine.keyDown('AltRight')
    expect(events).toEqual(['+pushToTalk'])
  })

  it('requires an exact match, so an extra modifier is a different chord', () => {
    const { engine, events } = setup()
    engine.keyDown('ShiftLeft')
    engine.keyDown('AltRight')
    expect(events).toEqual(['?ShiftLeft', '?AltRight'])
  })

  it('layers a longer chord on top of a held shorter one without releasing it', () => {
    const { engine, events } = setup()
    engine.keyDown('AltRight')
    engine.keyDown('MetaRight')
    expect(events).toEqual(['+pushToTalk', '+commandMode'])
    engine.keyUp('MetaRight')
    expect(events).toEqual(['+pushToTalk', '+commandMode', '-commandMode'])
    engine.keyUp('AltRight')
    expect(events.at(-1)).toBe('-pushToTalk')
  })

  it('releases every active chord that shares the lifted key', () => {
    const { engine, events } = setup()
    engine.keyDown('AltRight')
    engine.keyDown('MetaRight')
    engine.keyUp('AltRight')
    expect(events.slice(2).sort()).toEqual(['-commandMode', '-pushToTalk'])
  })

  it('recognises a standalone chord while another chord is being held', () => {
    const { engine, events } = setup()
    engine.keyDown('AltRight')
    engine.keyDown('Escape')
    expect(events).toEqual(['+pushToTalk', '+cancel'])
  })

  it('does not call a partial chord foreign', () => {
    const { engine, events } = setup()
    engine.keyDown('ControlLeft')
    engine.keyDown('MetaLeft')
    expect(events).toEqual([])
    engine.keyDown('KeyV')
    expect(events).toEqual(['+pasteLast'])
  })

  it('reports keys that lead to no chord', () => {
    const { engine, events } = setup()
    engine.keyDown('AltRight')
    engine.keyDown('KeyE')
    expect(events).toEqual(['+pushToTalk', '?KeyE'])
  })

  it('re-activates on a second press, enabling double-tap detection', () => {
    const { engine, events } = setup()
    engine.keyDown('AltRight')
    engine.keyUp('AltRight')
    engine.keyDown('AltRight')
    expect(events).toEqual(['+pushToTalk', '-pushToTalk', '+pushToTalk'])
  })

  it('skips unbound chords', () => {
    const { engine, events } = setup({ ...BINDINGS, handsFree: [] })
    engine.keyDown('AltRight')
    engine.keyDown('Space')
    expect(events).toEqual(['+pushToTalk', '?Space'])
  })

  it('forgets a key whose release was never seen', () => {
    const { engine, events, advance } = setup()
    engine.keyDown('ShiftLeft') // key-up lost, e.g. while the screen was locked
    advance(5 * 60_000)
    engine.keyDown('AltRight')
    expect(events).toEqual(['?ShiftLeft', '+pushToTalk'])
  })

  describe('tap-only chords', () => {
    const meeting = () => setup({ ...BINDINGS, meetingRecorder: ['AltRight', 'ShiftRight'] }, ['meetingRecorder'])

    it('activates once every key of the chord is released', () => {
      const { engine, events } = meeting()
      engine.keyDown('AltRight')
      engine.keyDown('ShiftRight')
      engine.keyUp('ShiftRight')
      expect(events).toEqual(['+pushToTalk', '~meetingRecorder'])
      engine.keyUp('AltRight')
      expect(events).toEqual(['+pushToTalk', '~meetingRecorder', '-pushToTalk', '+meetingRecorder'])
    })

    it('does nothing when the modifiers were held to type a character', () => {
      const { engine, events } = meeting()
      engine.keyDown('AltRight')
      engine.keyDown('ShiftRight')
      engine.keyDown('Digit7') // a backslash on a German Mac keyboard
      for (const code of ['Digit7', 'ShiftRight', 'AltRight']) engine.keyUp(code)
      expect(events).not.toContain('+meetingRecorder')
    })

    it('does nothing when a character was typed before the chord was complete', () => {
      const { engine, events } = meeting()
      engine.keyDown('ShiftRight')
      engine.keyDown('KeyA')
      engine.keyUp('KeyA')
      engine.keyDown('AltRight')
      engine.keyUp('AltRight')
      engine.keyUp('ShiftRight')
      expect(events).not.toContain('+meetingRecorder')

      engine.keyDown('AltRight')
      engine.keyDown('ShiftRight')
      engine.keyUp('AltRight')
      engine.keyUp('ShiftRight')
      expect(events.at(-1)).toBe('+meetingRecorder')
    })

    it('does nothing when a key it does not track was pressed meanwhile', () => {
      const { engine, events } = meeting()
      engine.keyDown('ShiftRight')
      engine.keyDown('AltRight')
      engine.disarm()
      engine.keyUp('ShiftRight')
      engine.keyUp('AltRight')
      expect(events).toEqual(['~meetingRecorder'])
    })
  })

  it('applies new bindings', () => {
    const { engine, events } = setup()
    engine.setBindings({ ...BINDINGS, pushToTalk: ['Fn'], commandMode: ['Fn', 'ControlLeft'], handsFree: [] })
    engine.keyDown('AltRight')
    engine.keyUp('AltRight')
    engine.keyDown('Fn')
    expect(events).toEqual(['?AltRight', '+pushToTalk'])
  })
})
