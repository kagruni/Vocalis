// Writes the English Localizable.strings of each iOS extension from its Swift sources, so a
// translation is a matter of adding another .lproj folder with the same keys.
//
//   node scripts/native-strings.mjs           # rewrite targets/ios/*/en.lproj/Localizable.strings
//   node scripts/native-strings.mjs --check   # exit 1 if a file is out of date (tests run this)
//
// Keys are the English text, the way SwiftUI and String(localized:) look them up: a literal passed
// to Text, Label, Button, accessibilityLabel and friends is a LocalizedStringKey, and every other
// user-facing string goes through String(localized: "…"). Interpolations become format
// specifiers: %lld for the Int values listed in INT_VALUES, %@ for everything else (Strings).
// Kit/ (a copy of native/UndertoneKit) has no user-facing text and is skipped. Android keeps its
// strings in each module's res/values/strings.xml.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

const root = join(import.meta.dirname, '..')
const TARGETS = ['keyboard', 'share', 'widgets', 'app']

/**
 * Where each target's Swift lives and where its strings go. The app's own Swift is its App
 * Intents (plugins/withUndertoneAppIntents.js copies them, and these strings, into the app).
 */
const SOURCES = {
  app: { files: () => [...swiftFiles(join(root, 'native/AppIntents')), join(root, 'targets/ios/widgets/Shared/UndertoneIntents.swift')], base: join(root, 'native/AppIntents') },
}
const sourcesOf = (target) => SOURCES[target] ?? { files: () => swiftFiles(join(root, 'targets/ios', target)), base: join(root, 'targets/ios', target) }

/** Interpolated values that are Ints (formatted as %lld by Foundation). */
const INT_VALUES = new Set(['seconds', 'left'])

/** Calls whose first argument, when a literal, is a localized key. */
const CALLS = [
  'String\\(localized: ',
  'Text\\(',
  'Label\\(',
  'Button\\(',
  'Picker\\(',
  'TextField\\(',
  'Toggle\\(',
  '\\.accessibilityLabel\\(',
  '\\.accessibilityHint\\(',
  '\\.accessibilityValue\\(',
  '\\.configurationDisplayName\\(',
  '\\.description\\(',
  '\\.displayName\\(',
  '\\.navigationTitle\\(',
  'IntentDescription\\(',
  'LocalizedStringResource = ',
  'TypeDisplayRepresentation = ',
  'shortTitle: ',
  'Summary\\(',
]
const START = new RegExp(`(?:${CALLS.join('|')})"`, 'g')

/** The end (exclusive) of the Swift string literal starting at `start`, interpolations included. */
function literalEnd(text, start) {
  let index = start + 1
  while (index < text.length) {
    const char = text[index]
    if (char === '\\' && text[index + 1] === '(') {
      let depth = 1
      index += 2
      while (depth > 0 && index < text.length) {
        if (text[index] === '"') {
          index = literalEnd(text, index)
          continue
        }
        if (text[index] === '(') depth++
        else if (text[index] === ')') depth--
        index++
      }
      continue
    }
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '"') return index + 1
    index++
  }
  throw new Error(`Unterminated string literal at ${start}`)
}

/** Where the interpolation `\\(…)` starting at `index` in a literal's body ends (its `)`). */
function interpolationEnd(body, index) {
  let depth = 0
  for (let at = index + 1; at < body.length; at++) {
    if (body[at] === '"') {
      at = literalEnd(body, at) - 1
      continue
    }
    if (body[at] === '(') depth++
    else if (body[at] === ')' && --depth === 0) return at
  }
  throw new Error(`Unterminated interpolation in ${body}`)
}

/** The literal's lookup key: escapes resolved, interpolations as format specifiers. */
function keyOf(literal) {
  const body = literal.slice(1, -1)
  let key = ''
  for (let index = 0; index < body.length; index++) {
    const char = body[index]
    if (char === '\\' && body[index + 1] === '(') {
      const close = interpolationEnd(body, index)
      const expression = body.slice(index + 2, close).trim()
      // App Intents placeholders: a parameter (\(\.$language)) or the app's name (\(.applicationName)).
      const token = /^\\?\.\$?(\w+)$/.exec(expression)
      key += token ? `${'$'}{${token[1]}}` : INT_VALUES.has(expression) ? '%lld' : '%@'
      index = close
      continue
    }
    if (char === '\\') {
      const next = body[++index]
      key += next === 'n' ? '\n' : next === 't' ? '\t' : next
      continue
    }
    key += char === '%' ? '%%' : char
  }
  return key
}

function swiftFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'Kit' || entry.name.endsWith('.lproj')) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return swiftFiles(path)
    return entry.name.endsWith('.swift') ? [path] : []
  })
}

/** Every key used in a target, with the first file that uses it. */
export function keysFor(target) {
  const { files, base: dir } = sourcesOf(target)
  const keys = new Map()
  for (const file of files().sort()) {
    const text = readFileSync(file, 'utf8')
    // An App Enum's case names: `.any: "Whatever is recording"`.
    for (const block of text.matchAll(/caseDisplayRepresentations[^=]*= \[([\s\S]*?)\n\s*\]/g)) {
      for (const literal of block[1].matchAll(/: ("(?:[^"\\]|\\.)*")/g)) {
        const key = keyOf(literal[1])
        if (!keys.has(key)) keys.set(key, relative(dir, file))
      }
    }
    for (const match of text.matchAll(START)) {
      const start = match.index + match[0].length - 1
      const line = text.slice(text.lastIndexOf('\n', start) + 1, start)
      if (line.trimStart().startsWith('//')) continue
      const literal = text.slice(start, literalEnd(text, start))
      const key = keyOf(literal)
      // Symbols and identifiers are not text.
      if (!/[A-Za-z]/.test(key) || /^[a-z0-9.\-_]+$/.test(key) && !/^[a-z]+$/.test(key)) continue
      if (!keys.has(key)) keys.set(key, relative(dir, file))
    }
  }
  return keys
}

/** App Shortcut phrases (AppShortcuts.strings), which Siri and Spotlight read. */
export function phrasesFor(target) {
  if (target !== 'app') return []
  const phrases = []
  for (const file of sourcesOf(target).files().sort()) {
    const text = readFileSync(file, 'utf8')
    for (const list of text.matchAll(/phrases: \[([^\]]*)\]/g)) {
      for (const literal of list[1].matchAll(/"(?:[^"\\]|\\.)*"/g)) phrases.push(keyOf(literal[0]))
    }
  }
  return [...new Set(phrases)]
}

const escape = (text) => text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')

export function stringsFile(target) {
  const lines = [
    `/* English strings of ${target === 'app' ? "the app's App Intents" : `the ${target} extension`}. Generated by scripts/native-strings.mjs from the`,
    '   Swift sources; do not edit by hand. A translation is <language>.lproj/Localizable.strings with',
    '   the same keys. */',
    '',
  ]
  const byFile = new Map()
  for (const [key, file] of keysFor(target)) {
    if (!byFile.has(file)) byFile.set(file, [])
    byFile.get(file).push(key)
  }
  for (const [file, keys] of byFile) {
    lines.push(`/* ${file} */`)
    for (const key of keys) lines.push(`"${escape(key)}" = "${escape(key)}";`)
    lines.push('')
  }
  return lines.join('\n')
}

export const stringsPath = (target, table = 'Localizable') => join(sourcesOf(target).base, `en.lproj/${table}.strings`)

/** Every file this script writes, as [path, wanted contents]. */
export function outputs() {
  return TARGETS.flatMap((target) => {
    const files = [[stringsPath(target), stringsFile(target)]]
    const phrases = phrasesFor(target)
    if (phrases.length) {
      const lines = ['/* App Shortcut phrases. Generated by scripts/native-strings.mjs; ${applicationName} is the app\'s name. */', '']
      for (const phrase of phrases) lines.push(`"${escape(phrase)}" = "${escape(phrase)}";`)
      files.push([stringsPath(target, 'AppShortcuts'), lines.join('\n') + '\n'])
    }
    return files
  })
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const check = process.argv.includes('--check')
  let stale = false
  for (const [path, wanted] of outputs()) {
    let current = ''
    try {
      current = readFileSync(path, 'utf8')
    } catch {}
    if (current === wanted) continue
    if (check) {
      console.error(`${relative(root, path)} is out of date: run node scripts/native-strings.mjs`)
      stale = true
    } else {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, wanted)
      console.log(`wrote ${relative(root, path)}`)
    }
  }
  process.exit(stale ? 1 : 0)
}

export { TARGETS }
