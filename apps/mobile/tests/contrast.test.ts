import { describe, expect, it } from 'vitest'
import { dark, light, type Palette } from '../src/theme/colors'

// WCAG 2.2 contrast between the theme's text colours and the backgrounds they are drawn on, in
// both appearances. Text needs 4.5:1 (1.4.3, AA for body-size text); the borders and tracks that
// identify a control need 3:1 (1.4.11).

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

type Token = keyof Palette
const PAGES: Token[] = ['paper', 'surface', 'sunken']

/** Every text colour, and the backgrounds the screens put it on. */
const TEXT: [Token, Token[]][] = [
  ['ink', [...PAGES, 'accentSoft']],
  ['inkSoft', [...PAGES, 'accentSoft']],
  ['inkFaint', PAGES],
  // Ghost buttons, links and the accent icons on their soft tiles.
  ['accent', [...PAGES, 'accentSoft']],
  // Primary buttons; the big mic turns `bad` while it records.
  ['accentInk', ['accent', 'bad']],
  // Notices draw their tone on its soft background; warnings also sit on cards.
  ['good', [...PAGES, 'goodSoft']],
  ['warn', [...PAGES, 'warnSoft']],
  ['bad', [...PAGES, 'badSoft']],
]

describe.each([
  ['light', light],
  ['dark', dark],
] as const)('%s theme contrast', (_name, palette) => {
  it.each(TEXT)('%s text reaches 4.5:1 on its backgrounds', (text, backgrounds) => {
    for (const background of backgrounds) {
      expect({ background, ratio: contrast(palette[text], palette[background]) >= 4.5 }).toEqual({ background, ratio: true })
    }
  })

  it('control borders and switch tracks reach 3:1', () => {
    for (const background of PAGES) {
      expect(contrast(palette.control, palette[background])).toBeGreaterThanOrEqual(3)
    }
  })
})
