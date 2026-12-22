// The app's user-facing strings, looked up by key: `t('history.title')`, or with values for its
// `{placeholders}`: `t('history.wordCount', { wordCount: 12 })`. English is the only table for
// now (./en.ts); a translation is another table with the same keys, picked in `strings` below.
// Keys and their placeholders are checked by TypeScript, so a missing key or a missing value
// fails `npm run typecheck`.
import { en } from './en'

export type StringKey = keyof typeof en

/** The `{name}` placeholders in a string type, as a union of names. */
type Placeholders<S extends string> = S extends `${string}{${infer Name}}${infer Rest}` ? Name | Placeholders<Rest> : never

type Values<K extends StringKey> = [Placeholders<(typeof en)[K]>] extends [never]
  ? []
  : [values: Record<Placeholders<(typeof en)[K]>, string | number>]

/** The table in use. Every translation must have every key English has. */
const strings: Record<StringKey, string> = en

export function t<K extends StringKey>(key: K, ...[values]: Values<K>): string {
  const text = strings[key] ?? key
  if (!values) return text
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = (values as Record<string, string | number>)[name]
    return value === undefined ? match : String(value)
  })
}

/**
 * English plurals: `plural(count, 'history.word', 'history.words')`. Both keys take `{count}`.
 * A language with other plural rules gets them here when it is added.
 */
export function plural<K extends StringKey>(count: number, one: K, other: K): string {
  const key = count === 1 ? one : other
  return (t as (key: StringKey, values: Record<string, number>) => string)(key, { count })
}
