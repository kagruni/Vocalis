import { describe, expect, it } from 'vitest'
import type { KeyCode, Platform } from '@undertone/core/types'
import { parseLsappinfo } from '../src/main/context/activeApp'
import { Paster, type ClipboardLike } from '../src/main/output/paster'

function setup(options: { platform?: Platform; canSendKeys?: boolean; tapWorks?: boolean; onTap?: (clip: { text: string }) => void } = {}) {
  const clip = { text: 'previous clipboard' }
  const log: string[] = []
  const clipboard: ClipboardLike = {
    readText: async () => clip.text,
    writeText: async (text) => {
      log.push(`write:${text}`)
      clip.text = text
    },
    clear: async () => {
      log.push('clear')
      clip.text = ''
    },
    snapshot: async () => {
      log.push('snapshot')
      return { saved: clip.text }
    },
    restore: async (snapshot) => {
      clip.text = (snapshot as { saved: string }).saved
      log.push(`restore:${clip.text}`)
    },
  }
  const sleeps: (() => void)[] = []
  const paster = new Paster({
    clipboard,
    platform: options.platform ?? 'darwin',
    canSendKeys: () => options.canSendKeys ?? true,
    tap: (code: KeyCode, modifiers: KeyCode[]) => {
      log.push(`tap:${[...modifiers, code].join('+')}`)
      if (options.tapWorks === false) return false
      options.onTap?.(clip)
      return true
    },
    waitForRelease: async () => {
      log.push('waitForRelease')
    },
    // Sleeps resolve only when the test says so, which makes the ordering observable.
    sleep: () => new Promise<void>((resolve) => sleeps.push(resolve)),
  })
  /** Runs timers and microtasks until nothing more is waiting. */
  const drain = async (): Promise<void> => {
    for (let i = 0; i < 100; i++) {
      await Promise.resolve()
      sleeps.shift()?.()
    }
  }
  return { paster, clipboard, clip, log, drain }
}

describe('Paster.paste', () => {
  it('waits for keys to lift, pastes with the platform shortcut, then restores the clipboard', async () => {
    const t = setup()
    const pasting = t.paster.paste('Hello. ')
    await t.drain()
    expect(await pasting).toBe('pasted')
    expect(t.log).toEqual([
      'waitForRelease',
      'snapshot',
      'write:Hello. ',
      'tap:MetaLeft+KeyV',
      'restore:previous clipboard',
    ])
    expect(t.clip.text).toBe('previous clipboard')
  })

  it('uses Ctrl+V off the Mac', async () => {
    const t = setup({ platform: 'win32' })
    void t.paster.paste('x')
    await t.drain()
    expect(t.log).toContain('tap:ControlLeft+KeyV')
  })

  it('leaves the clipboard alone when keystrokes cannot be sent', async () => {
    const t = setup({ canSendKeys: false })
    expect(await t.paster.paste('Hello')).toBe('failed')
    await t.drain()
    expect(t.log).toEqual([])
    expect(t.clip.text).toBe('previous clipboard')
  })

  it('reports a failed keystroke and puts the clipboard back straight away', async () => {
    const t = setup({ tapWorks: false })
    const pasting = t.paster.paste('Hello')
    await t.drain()
    expect(await pasting).toBe('failed')
    expect(t.clip.text).toBe('previous clipboard')
  })

  it('writes through the transient path when the clipboard offers one', async () => {
    const t = setup()
    t.clipboard.writeTransient = async (text) => {
      t.log.push(`transient:${text}`)
      t.clip.text = text
    }
    void t.paster.paste('Hello')
    await t.drain()
    expect(t.log).toContain('transient:Hello')
    expect(t.log.some((entry) => entry.startsWith('write:'))).toBe(false)
    expect(t.clip.text).toBe('previous clipboard')
  })

  it('does not restore over something the user copied in the meantime', async () => {
    const t = setup({ onTap: (clip) => (clip.text = 'copied by the user') })
    void t.paster.paste('Hello')
    await t.drain()
    expect(t.clip.text).toBe('copied by the user')
    expect(t.log.some((entry) => entry.startsWith('restore:'))).toBe(false)
  })
})

describe('Paster.copySelection', () => {
  it('copies the selection and puts the clipboard back', async () => {
    const t = setup({ onTap: (clip) => (clip.text = 'the selected words') })
    const copying = t.paster.copySelection()
    await t.drain()
    expect(await copying).toBe('the selected words')
    expect(t.log).toEqual(['snapshot', 'clear', 'waitForRelease', 'tap:MetaLeft+KeyC', 'restore:previous clipboard'])
  })

  it('returns nothing when there is no selection', async () => {
    const t = setup()
    const copying = t.paster.copySelection()
    await t.drain()
    expect(await copying).toBe('')
    expect(t.clip.text).toBe('previous clipboard')
  })

  it('does not disturb the clipboard when keystrokes cannot be sent', async () => {
    const t = setup({ canSendKeys: false })
    expect(await t.paster.copySelection()).toBe('')
    expect(t.log).toEqual([])
  })
})

describe('parseLsappinfo', () => {
  it('reads the full `lsappinfo info` layout', () => {
    const output = [
      '"Safari" ASN:0x0-0x4d04d: ',
      '    bundleID="com.apple.Safari"',
      '    bundle path="/Applications/Safari.app"',
      '    pid = 612 type="Foreground" flavor=3 Version="20621.1.15" fileType="APPL" creator="sfri" Arch=ARM64',
    ].join('\n')
    expect(parseLsappinfo(output)).toEqual({ app: 'Safari', bundleId: 'com.apple.Safari' })
  })

  it('reads the key=value layout', () => {
    const output = '"CFBundleIdentifier"="com.tinyspeck.slackmacgap"\n"LSDisplayName"="Slack"\n'
    expect(parseLsappinfo(output)).toEqual({ app: 'Slack', bundleId: 'com.tinyspeck.slackmacgap' })
  })

  it('degrades to unknown on anything else', () => {
    expect(parseLsappinfo('')).toEqual({ app: null, bundleId: null })
    expect(parseLsappinfo('[ NULL ]')).toEqual({ app: null, bundleId: null })
  })
})
