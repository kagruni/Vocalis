import { describe, expect, it, vi } from 'vitest'
import { decideLink, LINK_PROMPTS } from '../src/lib/linkGate'

describe('deep links that act at once', () => {
  it('start dictating straight away only with a valid launch token', () => {
    const consume = vi.fn((token: string) => token === 'good')
    expect(decideLink('dictate', { launch: 'good' }, consume)).toBe('run')
    expect(decideLink('dictate', { launch: 'forged' }, consume)).toBe('confirm')
    expect(decideLink('dictate', {}, consume)).toBe('confirm')
    expect(decideLink('dictate', { launch: '' }, consume)).toBe('confirm')
    expect(decideLink('dictate', { launch: ['good', 'x'] }, consume)).toBe('run')
    expect(consume).toHaveBeenCalledTimes(3)
  })

  it('use a token once', () => {
    const minted = new Set(['t1'])
    const consume = (token: string) => minted.delete(token)
    expect(decideLink('dictate', { launch: 't1' }, consume)).toBe('run')
    expect(decideLink('dictate', { launch: 't1' }, consume)).toBe('confirm')
  })

  it('polish without asking only with auto=1 and a valid token', () => {
    const consume = vi.fn((token: string) => token === 'good')
    expect(decideLink('polish', { auto: '1', launch: 'good' }, consume)).toBe('run')
    expect(decideLink('polish', { auto: '1' }, consume)).toBe('confirm')
    expect(decideLink('polish', { auto: '1', launch: 'bad' }, consume)).toBe('confirm')
    // Without auto=1 the text is only shown; the token is left alone.
    consume.mockClear()
    expect(decideLink('polish', { launch: 'good' }, consume)).toBe('none')
    expect(decideLink('polish', { auto: '0' }, consume)).toBe('none')
    expect(consume).not.toHaveBeenCalled()
  })

  it('asks when the native check fails', () => {
    expect(
      decideLink('dictate', { launch: 'x' }, () => {
        throw new Error('no module')
      }),
    ).toBe('confirm')
  })

  it('says what is about to happen', () => {
    expect(LINK_PROMPTS.dictate.title).toBe('Start dictating?')
    expect(LINK_PROMPTS.polish.title).toBe('Polish this text?')
  })
})
