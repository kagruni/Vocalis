#!/usr/bin/env node
// Copies UndertoneKit's sources (native/UndertoneKit/Sources/UndertoneKit, the Swift package with
// the keyboard's state machine, engine selection, pending queue, session protocol and app
// commands) to the places Xcode compiles them: the keyboard, share and widget targets and the
// undertone-shared module. None can depend on a local Swift package under continuous native
// generation, so they get copies; tests/keyboardContract.test.ts fails when a copy is out of date.
// A few single files are shared between targets the same way (FILE_COPIES).
//
//   node scripts/sync-native-kit.mjs          # write the copies
//   node scripts/sync-native-kit.mjs --check  # exit 1 if any copy differs
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
export const KIT_SOURCE = join(root, 'native/UndertoneKit/Sources/UndertoneKit')
/**
 * Where Kit is compiled. The share and widget extensions leave out the on-device speech
 * recognition: they never record, and linking Speech would oblige them to carry its purpose string.
 */
export const KIT_COPIES = [
  { directory: join(root, 'targets/ios/keyboard/Kit'), exclude: [] },
  { directory: join(root, 'targets/ios/share/Kit'), exclude: ['PartialSpeech.swift'] },
  { directory: join(root, 'targets/ios/widgets/Kit'), exclude: ['PartialSpeech.swift'] },
  { directory: join(root, 'modules/undertone-shared/ios/Kit'), exclude: [] },
]

/** Single files compiled in more than one target: [original, copy], relative to apps/mobile. */
export const FILE_COPIES = [
  // The JavaScriptCore host for the core bundle: the keyboard and the share extension.
  ['targets/ios/keyboard/Core/CoreRuntime.swift', 'targets/ios/share/Core/CoreRuntime.swift'],
  // The Live Activity's attributes must be the same type in the app (undertone-activity) and the widgets.
  ['modules/undertone-activity/ios/UndertoneRecordingAttributes.swift', 'targets/ios/widgets/Shared/UndertoneRecordingAttributes.swift'],
]

export function header(name, from = `native/UndertoneKit/Sources/UndertoneKit/${name}`) {
  return `// Copied from ${from} by scripts/sync-native-kit.mjs.\n// Edit the original, then run \`npm run sync-kit\`.\n`
}

function fileCopy([source, target]) {
  return { path: join(root, target), contents: header(source.split('/').pop(), source) + readFileSync(join(root, source), 'utf8') }
}

/** The files each copy should contain, by name (all of Kit, less [exclude]). */
export function expectedCopies(exclude = []) {
  const files = readdirSync(KIT_SOURCE).filter((name) => name.endsWith('.swift') && !exclude.includes(name)).sort()
  return new Map(files.map((name) => [name, header(name) + readFileSync(join(KIT_SOURCE, name), 'utf8')]))
}

/** Differences between the copies and the source, as readable lines. */
export function staleCopies() {
  const problems = []
  for (const { directory, exclude } of KIT_COPIES) {
    const expected = expectedCopies(exclude)
    const present = existsSync(directory) ? readdirSync(directory).filter((name) => name.endsWith('.swift')) : []
    for (const [name, contents] of expected) {
      const path = join(directory, name)
      if (!existsSync(path)) problems.push(`${path} is missing`)
      else if (readFileSync(path, 'utf8') !== contents) problems.push(`${path} differs from the source`)
    }
    for (const name of present) if (!expected.has(name)) problems.push(`${join(directory, name)} has no source`)
  }
  for (const pair of FILE_COPIES) {
    const { path, contents } = fileCopy(pair)
    if (!existsSync(path)) problems.push(`${path} is missing`)
    else if (readFileSync(path, 'utf8') !== contents) problems.push(`${path} differs from the source`)
  }
  return problems
}

function sync() {
  for (const { directory, exclude } of KIT_COPIES) {
    const expected = expectedCopies(exclude)
    if (existsSync(directory)) rmSync(directory, { recursive: true })
    mkdirSync(directory, { recursive: true })
    for (const [name, contents] of expected) writeFileSync(join(directory, name), contents)
  }
  for (const pair of FILE_COPIES) {
    const { path, contents } = fileCopy(pair)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--check')) {
    const problems = staleCopies()
    for (const problem of problems) console.error(problem)
    process.exit(problems.length ? 1 : 0)
  } else {
    sync()
    console.log(`Copied ${expectedCopies().size} files to ${KIT_COPIES.length} places, and ${FILE_COPIES.length} shared files`)
  }
}
