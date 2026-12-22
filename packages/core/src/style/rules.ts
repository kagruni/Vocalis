import type { PreferenceScope } from '../types'
import { normalizeScope, scopeChips } from './scope'

/**
 * What command mode's answer turned out to be: text to insert, or a standing rule to save.
 * `unread` lists the parts of the model's scope that could not be understood (e.g. a kind of app
 * or a language Vocalis does not know), so the rule applies more widely than was asked for.
 */
export type CommandAnswer =
  | { kind: 'text'; text: string }
  | { kind: 'rule'; rule: string; scope: PreferenceScope; unread: string[] }

/** Rules longer than this are not rules; they are text that happens to look like JSON. */
const MAX_RULE_CHARS = 300

/** Words around the rule object, such as "Sure, saved:", that still leave the object as the whole answer. */
const MAX_PREFACE_CHARS = 60

/**
 * Reads command mode's answer. The model is asked to reply with `{"rule": …, "scope": {…}}`
 * when the user stated a standing rule rather than asking for text. The object may sit in a code
 * fence or after a short preface on its own line ("Got it:"), which models add despite being
 * asked not to, but it has to be the whole substance of the answer. Anything else (prose, broken
 * JSON, JSON of another shape, more than one object) is text to insert, as before rules existed.
 */
export function parseCommandAnswer(answer: string): CommandAnswer {
  const text = answer.trim()
  const json = ruleObject(text)
  if (json === null) return { kind: 'text', text }
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return { kind: 'text', text }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { kind: 'text', text }
  const fields = parsed as Record<string, unknown>
  const keys = Object.keys(fields)
  if (typeof fields.rule !== 'string' || keys.some((key) => key !== 'rule' && key !== 'scope')) return { kind: 'text', text }
  const rule = fields.rule.trim()
  if (!rule || rule.length > MAX_RULE_CHARS || rule.includes('\n')) return { kind: 'text', text }
  if (fields.scope !== undefined && (typeof fields.scope !== 'object' || fields.scope === null || Array.isArray(fields.scope))) {
    return { kind: 'text', text }
  }
  const scope = normalizeScope(fields.scope)
  return { kind: 'rule', rule, scope, unread: unreadScope(fields.scope as Record<string, unknown> | undefined, scope) }
}

/**
 * The JSON object that makes up the answer, or `null` when the answer is something else. Allows
 * one code fence around it and a short preface or closing remark with no braces, brackets or
 * backticks of its own.
 */
function ruleObject(text: string): string | null {
  const fence = /```(?:json)?[^\S\n]*\n?([\s\S]*?)\n?```/gi
  const fences = [...text.matchAll(fence)]
  if (fences.length > 1) return null
  let body = text
  let outside = ''
  if (fences.length === 1) {
    const match = fences[0]!
    body = match[1]!.trim()
    outside = text.slice(0, match.index) + '\n' + text.slice(match.index! + match[0].length)
  } else {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end < start) return null
    body = text.slice(start, end + 1)
    outside = text.slice(0, start) + '\n' + text.slice(end + 1)
  }
  if (!body.startsWith('{') || !body.endsWith('}')) return null
  if (/[{}[\]`]/.test(outside)) return null
  const lines = outside.split('\n').map((line) => line.trim()).filter(Boolean)
  if (lines.length > 2 || lines.some((line) => line.length > MAX_PREFACE_CHARS)) return null
  return body
}

/** The values of the model's scope that {@link normalizeScope} had to drop. */
function unreadScope(raw: Record<string, unknown> | undefined, scope: PreferenceScope): string[] {
  if (!raw) return []
  const kept = scope as Record<string, unknown>
  const unread: string[] = []
  for (const [key, value] of Object.entries(raw)) {
    if (kept[key] !== undefined || value === null || value === undefined) continue
    if (typeof value === 'string') {
      if (value.trim()) unread.push(value.trim())
    } else {
      unread.push(key)
    }
  }
  return unread
}

/**
 * The pill's confirmation for a saved rule, e.g. "Saved: no exclamation marks · Email". When
 * part of the scope could not be read, it says where the rule applies instead, and what was
 * not understood: "Saved: no emoji · Everywhere (couldn't limit to chat)". The rule can be
 * undone, or its limits edited on the Style page.
 */
export function describeSavedRule(rule: string, scope: PreferenceScope, unread: readonly string[] = []): string {
  const name = rule.replace(/[.!]+$/, '')
  const shown = name.charAt(0).toLowerCase() + name.slice(1)
  const chips = scopeChips(scope).map((chip) => chip.label)
  if (unread.length > 0 && chips.length === 0) chips.push('Everywhere')
  const message = ['Saved: ' + shown, ...chips].join(' · ')
  return unread.length > 0 ? `${message} (couldn't limit to ${unread.join(', ')})` : message
}
