// The desktop app's palette (apps/desktop/src/renderer/shared/base.css), so both apps look like
// one product: warm paper, ink, and an orange accent. A few tokens are a shade darker (light) or
// lighter (dark) than desktop's so every text colour reaches WCAG AA (4.5:1) on paper, surface and
// sunken, and `control` reaches 3:1 for input borders and switch tracks (tests/contrast.test.ts).

export interface Palette {
  paper: string
  surface: string
  sunken: string
  ink: string
  inkSoft: string
  inkFaint: string
  line: string
  lineStrong: string
  /** Borders and tracks that identify a control (text fields, an off switch): 3:1 on any background. */
  control: string
  accent: string
  accentInk: string
  accentSoft: string
  good: string
  goodSoft: string
  warn: string
  warnSoft: string
  bad: string
  badSoft: string
}

export const light: Palette = {
  paper: '#f6f5f2',
  surface: '#ffffff',
  sunken: '#efede8',
  ink: '#1c1b19',
  inkSoft: '#5b5850',
  inkFaint: '#6d6a63',
  line: '#e2dfd8',
  lineStrong: '#cfcbc2',
  control: '#898680',
  accent: '#b2491b',
  accentInk: '#ffffff',
  accentSoft: '#fbe9df',
  good: '#2d774b',
  goodSoft: '#e3f2e8',
  warn: '#8e6200',
  warnSoft: '#fbf0d3',
  bad: '#b3261e',
  badSoft: '#fbe4e2',
}

export const dark: Palette = {
  paper: '#171614',
  surface: '#201f1c',
  sunken: '#121110',
  ink: '#f1efe9',
  inkSoft: '#b5b1a6',
  inkFaint: '#8b877e',
  line: '#2e2c28',
  lineStrong: '#403d37',
  control: '#6e6c67',
  accent: '#e8743f',
  accentInk: '#1c1b19',
  accentSoft: '#3a2318',
  good: '#6cc08c',
  goodSoft: '#1a2c21',
  warn: '#e0b040',
  warnSoft: '#2e2613',
  bad: '#f0857d',
  badSoft: '#351b19',
}

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const
export const radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const
