import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// The core has to run in Node, in Electron's renderer, in React Native (Hermes) and in a bare
// JavaScriptCore context inside the iOS keyboard. Only relative imports keep it that way.

const SRC = join(import.meta.dirname, '../src')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx|js|mjs)$/.test(entry.name) ? [path] : []
  })
}

/** Every module specifier in a file: static and dynamic imports, re-exports, `require` and `import()` types. */
function specifiers(source: string): string[] {
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  return patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1] ?? ''))
}

/** Host objects that only some platforms have. Web-standard ones (fetch, AbortSignal…) are fine. */
const HOST_GLOBALS = /\b(process|Buffer|__dirname|__filename|window|document|navigator|localStorage|sessionStorage|XMLHttpRequest)\s*[.[(]/

describe('@undertone/core purity', () => {
  const files = sourceFiles(SRC)

  it('has source files to check', () => {
    expect(files.length).toBeGreaterThan(10)
  })

  it.each(files.map((file) => [relative(SRC, file), file]))('%s imports only other core files', (_name, file) => {
    const external = specifiers(readFileSync(file, 'utf8')).filter((specifier) => !specifier.startsWith('.'))
    expect(external).toEqual([])
  })

  it.each(files.map((file) => [relative(SRC, file), file]))('%s does not touch Node or DOM host objects', (_name, file) => {
    // Comments may mention them; code may not.
    const code = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(code).not.toMatch(HOST_GLOBALS)
  })
})
