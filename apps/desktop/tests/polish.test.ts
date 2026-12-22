import { describe, expect, it } from 'vitest'
import { DEFAULT_POLISH_PROMPTS } from '@undertone/core/defaults'
import type { HistoryEntry, PolishPrompt } from '@undertone/core/types'
import { DictationController } from '../src/main/dictation/controller'
import { runPolish } from '../src/main/polish'
import type { LanguageModel } from '@undertone/core/providers'
import type { Prompt } from '@undertone/core/prompts'
import { notPastedMessage } from '../src/main/output/paster'

function setup(options: {
  selection?: string
  /** Text returned by copying after "select all". */
  field?: string
  reply?: string | null
  prompts?: PolishPrompt[]
  delivery?: 'pasted' | 'failed'
} = {}) {
  const log: string[] = []
  const prompts: Prompt[] = []
  const history: Omit<HistoryEntry, 'id'>[] = []
  let selectedAll = false
  const controller = new DictationController({
    recorder: { start: async () => {}, stop: async () => ({ pcm: new Int16Array(0), durationMs: 0, peakLevel: 0 }), cancel: () => {} },
    captureContext: async () => ({ app: null, bundleId: null, textBeforeCursor: null }),
    captureSelection: async () => '',
    captureScreen: async () => null,
    present: () => {},
    process: async () => ({ rawText: '', text: '', language: null, warning: null }),
    deliver: async () => 'pasted',
    record: () => {},
    saveRule: () => '',
    pasteLast: () => {},
    play: () => {},
    onState: () => {},
    options: () => ({ doubleTapHandsFree: true, pasteLastLabel: '⌃⌘V' }),
  })
  const model: LanguageModel = {
    label: 'test-model',
    complete: async (prompt) => {
      prompts.push(prompt)
      return options.reply ?? ''
    },
    chat: async () => '',
  }
  const run = (promptId: string | null = null) =>
    runPolish(promptId, {
      controller,
      paster: {
        copySelection: async () => {
          log.push('copy')
          return selectedAll ? (options.field ?? '') : (options.selection ?? '')
        },
        selectAll: async () => {
          log.push('selectAll')
          selectedAll = true
          return true
        },
        paste: async (text) => {
          log.push(`paste:${text}`)
          return options.delivery ?? 'pasted'
        },
      },
      languageModel: () => (options.reply === null ? null : model),
      captureContext: async () => ({ app: 'Mail', bundleId: 'com.apple.mail', textBeforeCursor: null }),
      prompts: () => options.prompts ?? DEFAULT_POLISH_PROMPTS,
      record: (entry) => history.push(entry),
      keyLabels: () => ({ pasteLast: '⌃⌘V', undo: '⌘Z' }),
    })
  return { run, controller, log, prompts, history }
}

describe('runPolish', () => {
  it('rewrites the selection in place and records it', async () => {
    const t = setup({ selection: 'hey can u send teh file', reply: ' Hey, can you send the file? ' })
    await t.run()
    expect(t.log).toEqual(['copy', 'paste:Hey, can you send the file?'])
    expect(t.prompts[0]?.user).toContain('<text>\nhey can u send teh file\n</text>')
    expect(t.prompts[0]?.user).toContain(DEFAULT_POLISH_PROMPTS[0]!.instruction)
    expect(t.prompts[0]?.user).toContain('App: Mail')
    expect(t.history[0]).toMatchObject({
      mode: 'polish',
      rawText: 'hey can u send teh file',
      text: 'Hey, can you send the file?',
      app: 'Mail',
      status: 'pasted',
    })
    expect(t.controller.getState()).toMatchObject({ phase: 'idle', message: 'Polish applied. ⌘Z to undo' })
  })

  it('takes the whole field when nothing is selected', async () => {
    const t = setup({ field: 'the whole draft', reply: 'The whole draft.' })
    await t.run()
    expect(t.log).toEqual(['copy', 'selectAll', 'copy', 'paste:The whole draft.'])
  })

  it('runs the prompt that was asked for', async () => {
    const t = setup({ selection: 'some long text', reply: 'Short text' })
    await t.run('concise')
    expect(t.prompts[0]?.user).toContain('fewer words')
    expect(t.controller.getState().message).toBe('Make concise applied. ⌘Z to undo')
  })

  it('says so when there is nothing to work on, or nothing to change', async () => {
    const empty = setup({ reply: 'unused' })
    await empty.run()
    expect(empty.controller.getState().message).toBe('There is no text here to polish')
    expect(empty.prompts).toEqual([])

    const same = setup({ selection: 'Already fine.', reply: 'Already fine.' })
    await same.run()
    expect(same.controller.getState().message).toBe('Nothing to change')
    expect(same.log).toEqual(['copy'])
    expect(same.history).toEqual([])
  })

  it('refuses very long text rather than rewriting a document', async () => {
    const t = setup({ selection: 'word '.repeat(3001), reply: 'unused' })
    await t.run()
    expect(t.controller.getState().message).toBe('That is too much text to polish in one go')
    expect(t.prompts).toEqual([])
  })

  it('reports a missing model or prompt as an error', async () => {
    const noModel = setup({ selection: 'text', reply: null })
    await noModel.run()
    expect(noModel.controller.getState()).toMatchObject({ phase: 'error', message: 'Polish needs a cleanup model. Set one up in Settings.' })

    const noPrompt = setup({ selection: 'text', reply: 'x', prompts: [] })
    await noPrompt.run()
    expect(noPrompt.controller.getState().message).toBe('Add a polish prompt in Settings first')
  })

  it('points the user to Paste last transcript when keystrokes cannot be sent', async () => {
    const t = setup({ selection: 'text here', reply: 'Text here.', delivery: 'failed' })
    await t.run()
    expect(t.controller.getState().message).toBe(notPastedMessage('⌃⌘V'))
    expect(t.history[0]?.status).toBe('error')
  })
})
