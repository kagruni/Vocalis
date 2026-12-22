import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// A static check over every screen and component: each touchable says what it is to VoiceOver and
// TalkBack, each switch and text field has a name, no text is shut out of Dynamic Type or font
// scaling, and user-facing text comes from the strings table (src/i18n). It reads the JSX as text,
// so it needs no React Native renderer.

const root = join(import.meta.dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return entry.name.endsWith('.tsx') ? [path] : []
  })
}

const FILES = [...sources('src/app'), ...sources('src/components')].map((path) => ({ path: relative(root, join(root, path)), text: readFileSync(join(root, path), 'utf8') }))

interface Element {
  file: string
  line: number
  name: string
  /** The opening tag's attributes, as written. */
  props: string
  /** Everything between the opening and closing tag ('' when self-closing). */
  body: string
}

/** Reads past a `{…}` expression, strings and template literals included. Returns the index after `}`. */
function skipExpression(text: string, start: number): number {
  let depth = 0
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (char === '"' || char === "'" || char === '`') {
      index = skipString(text, index)
      continue
    }
    if (char === '{') depth++
    if (char === '}') {
      depth--
      if (depth === 0) return index + 1
    }
  }
  return text.length
}

function skipString(text: string, start: number): number {
  const quote = text[start]
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === '\\') index++
    else if (quote === '`' && text[index] === '$' && text[index + 1] === '{') index = skipExpression(text, index + 1) - 1
    else if (text[index] === quote) return index
  }
  return text.length
}

/** Every `<Name …>` element in a file, with its attributes and children. */
function elements(file: { path: string; text: string }, name: string): Element[] {
  const { text } = file
  const found: Element[] = []
  const opening = new RegExp(`<${name}(?=[\\s/>])`, 'g')
  for (const match of text.matchAll(opening)) {
    let index = match.index + match[0].length
    let selfClosing = false
    while (index < text.length) {
      const char = text[index]
      if (char === '{') {
        index = skipExpression(text, index)
        continue
      }
      if (char === '"' || char === "'") {
        index = skipString(text, index) + 1
        continue
      }
      if (char === '/' && text[index + 1] === '>') {
        selfClosing = true
        break
      }
      if (char === '>') break
      index++
    }
    const props = text.slice(match.index + match[0].length, index)
    let body = ''
    if (!selfClosing) {
      // Children up to the matching closing tag (same-name elements nest).
      const after = index + 1
      let depth = 1
      const tags = new RegExp(`<${name}(?=[\\s/>])|</${name}>`, 'g')
      tags.lastIndex = after
      for (let tag = tags.exec(text); tag; tag = tags.exec(text)) {
        if (tag[0].startsWith('</')) depth--
        else depth++
        if (depth === 0) {
          body = text.slice(after, tag.index)
          break
        }
      }
    }
    found.push({ file: file.path, line: text.slice(0, match.index).split('\n').length, name, props, body })
  }
  return found
}

/** The text with every `{…}` expression taken out. */
function withoutExpressions(text: string): string {
  let out = ''
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '{') {
      index = skipExpression(text, index) - 1
      out += ' '
    } else out += text[index]
  }
  return out
}

const where = (element: Element) => `${element.file}:${element.line} <${element.name}>`
const has = (props: string, prop: string) => new RegExp(`(^|\\s)${prop}(=|\\s|$)`).test(props)

describe('accessibility of the app screens', () => {
  it('finds the screens', () => {
    expect(FILES.length).toBeGreaterThan(30)
  })

  it('gives every touchable a role, and a name when it has no text of its own', () => {
    const problems: string[] = []
    for (const file of FILES) {
      for (const name of ['Pressable', 'TouchableOpacity', 'TouchableHighlight', 'TouchableWithoutFeedback']) {
        for (const element of elements(file, name)) {
          // A touchable kept away from assistive technology on purpose (a backdrop that closes a
          // sheet, which has its own Close button) is fine.
          if (/accessible=\{false\}|importantForAccessibility="no(-hide-descendants)?"/.test(element.props)) continue
          if (!has(element.props, 'accessibilityRole')) problems.push(`${where(element)} has no accessibilityRole`)
          const named = has(element.props, 'accessibilityLabel') || /<Text[\s>]/.test(element.body)
          if (!named) problems.push(`${where(element)} has no accessibilityLabel and no text`)
        }
      }
    }
    expect(problems).toEqual([])
  })

  it('names every switch and text field', () => {
    const problems: string[] = []
    for (const file of FILES) {
      for (const name of ['Switch', 'TextInput']) {
        for (const element of elements(file, name)) {
          const named = has(element.props, 'accessibilityLabel') || (name === 'TextInput' && /\{\.\.\.input\}/.test(element.props))
          if (!named) problems.push(`${where(element)} has no accessibilityLabel`)
        }
      }
    }
    expect(problems).toEqual([])
  })

  it('lets text scale with the system font size', () => {
    const problems: string[] = []
    for (const file of FILES) {
      // allowFontScaling={false} shuts text out of Dynamic Type and Android's font size.
      if (/allowFontScaling=\{false\}/.test(file.text)) problems.push(`${file.path} turns off font scaling`)
      // A cap below 1.5 makes large text sizes useless; keep any cap generous.
      for (const cap of file.text.matchAll(/maxFontSizeMultiplier=\{([\d.]+)\}/g)) {
        if (Number(cap[1]) < 1.5) problems.push(`${file.path} caps font scaling at ${cap[1]}`)
      }
    }
    expect(problems).toEqual([])
  })

  it('keeps user-facing text in the strings table', () => {
    const problems: string[] = []
    for (const file of FILES) {
      for (const element of elements(file, 'Text')) {
        // Literal words between tags: <Text>Copy</Text>.
        const literal = withoutExpressions(element.body).replace(/<[^>]*>/g, ' ')
        if (/[A-Za-z]{2,}/.test(literal)) problems.push(`${where(element)} has literal text: ${literal.trim().slice(0, 60)}`)
      }
      for (const prop of ['label', 'title', 'lead', 'note', 'detail', 'placeholder', 'accessibilityLabel', 'accessibilityHint', 'hint']) {
        for (const match of file.text.matchAll(new RegExp(`\\s${prop}="([^"]*[A-Za-z][^"]*)"`, 'g'))) {
          // Example addresses are not words to translate.
          if (/^https?:\/\//.test(match[1]!)) continue
          problems.push(`${file.path}: ${prop}="${match[1]!.slice(0, 60)}" is not from the strings table`)
        }
      }
    }
    expect(problems).toEqual([])
  })
})
