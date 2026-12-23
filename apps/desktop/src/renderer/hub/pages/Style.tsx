import { useEffect, useState } from 'react'
import { CATEGORY_LABELS, EDITING_STRENGTH_LABELS, LANGUAGES, STYLE_LABELS } from '@undertone/core/defaults'
import {
  MAX_SAMPLE_WORDS,
  MIN_PROFILE_WORDS,
  MIN_SAMPLE_WORDS,
  VOICE_SCOPE,
  normalizeScope,
  profileReadiness,
  sampleProblem,
  scopeChips,
  withoutScopeField,
} from '@undertone/core/style'
import { countWords } from '@undertone/core/text'
import type {
  AppCategory,
  DeepPartial,
  EditingStrength,
  PreferenceScope,
  Settings,
  StyleId,
  WritingPreference,
  WritingSample,
} from '@undertone/core/types'
import type { RecentRule } from '@shared/types'
import { bridge } from '../../shared/bridge'
import { useAppInfo } from '../../shared/hooks'
import { IconButton, Page, Row, Toggle } from '../components'
import { cleanupService } from '../services'

const CATEGORIES = Object.keys(CATEGORY_LABELS) as AppCategory[]
const STYLES = Object.keys(STYLE_LABELS) as StyleId[]
const STRENGTHS = Object.keys(EDITING_STRENGTH_LABELS) as EditingStrength[]

type Update = (patch: DeepPartial<Settings>) => void

function useSamples(): WritingSample[] {
  const [samples, setSamples] = useState<WritingSample[]>([])
  useEffect(() => {
    const load = (): void => void bridge.invoke('samples:list').then(setSamples)
    load()
    return bridge.on('samples:changed', load)
  }, [])
  return samples
}

function useRecentRule(): RecentRule | null {
  const [rule, setRule] = useState<RecentRule | null>(null)
  useEffect(() => {
    void bridge.invoke('style:recentRule').then(setRule)
    return bridge.on('style:recentRuleChanged', setRule)
  }, [])
  return rule
}

export function Style({ settings, update }: { settings: Settings; update: Update }) {
  const info = useAppInfo(30_000)
  const samples = useSamples()
  const recentRule = useRecentRule()

  return (
    <Page
      title="Style"
      lead="How your words are written depends on where you are typing. Pick a tone for each kind of app, and teach it how you write."
    >
      {!settings.cleanup.enabled && (
        <div className="notice">Styles are applied when dictation is cleaned up, which is switched off in Settings.</div>
      )}
      {CATEGORIES.map((category) => (
        <section key={category} className="section">
          <h2>{CATEGORY_LABELS[category].label}</h2>
          <p className="section-note">{CATEGORY_LABELS[category].examples}</p>
          <div className="style-options" role="radiogroup" aria-label={CATEGORY_LABELS[category].label}>
            {STYLES.map((style) => {
              const selected = settings.styles[category] === style
              return (
                <button
                  key={style}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={selected ? 'style-option is-selected' : 'style-option'}
                  onClick={() => update({ styles: { [category]: style } })}
                >
                  <span className="style-name">{STYLE_LABELS[style].label}</span>
                  <span className="style-sample">{STYLE_LABELS[style].sample}</span>
                </button>
              )
            })}
          </div>
        </section>
      ))}

      <section className="section">
        <h2>How much to edit</h2>
        <p className="section-note">How freely your dictation may be changed on its way to the page.</p>
        <div className="style-options strength-options" role="radiogroup" aria-label="Editing strength">
          {STRENGTHS.map((strength) => {
            const selected = settings.editingStrength === strength
            return (
              <button
                key={strength}
                type="button"
                role="radio"
                aria-checked={selected}
                className={selected ? 'style-option is-selected' : 'style-option'}
                onClick={() => update({ editingStrength: strength })}
              >
                <span className="style-name">{EDITING_STRENGTH_LABELS[strength].label}</span>
                <span className="style-sample">{EDITING_STRENGTH_LABELS[strength].detail}</span>
              </button>
            )
          })}
        </div>
      </section>

      <VoiceSection settings={settings} update={update} samples={samples} />
      <PromptExamples settings={settings} samples={samples} />
      <Rules settings={settings} update={update} recentRule={recentRule} />

      {info?.platform === 'darwin' && (
        <section className="section">
          <h2>Match the conversation</h2>
          <div className="card">
            <Row
              title="Match how you write in Messages and WhatsApp"
              detail="Reads your own recent messages in the open chat and picks the tone that matches, for that dictation only. Message text is sent to your cleanup model. Needs the helper and Accessibility access."
            >
              <Toggle
                checked={settings.styleDetection}
                label="Match how you write in Messages and WhatsApp"
                onChange={(styleDetection) => update({ styleDetection })}
              />
            </Row>
          </div>
        </section>
      )}
    </Page>
  )
}

/** What the word count is missing, or has too much of, for a sample. */
function sampleLimitNote(words: number): string {
  if (words < MIN_SAMPLE_WORDS) return `, at least ${MIN_SAMPLE_WORDS} needed`
  if (words > MAX_SAMPLE_WORDS) return `, at most ${MAX_SAMPLE_WORDS.toLocaleString()}: paste a shorter part`
  return ''
}

/** Paste box for a new sample; checks the length before it goes anywhere. */
function SampleForm({ scope, placeholder }: { scope: string; placeholder: string }) {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const words = countWords(draft)
  const add = (): void => {
    const problem = sampleProblem(draft)
    if (problem) {
      setError(problem)
      return
    }
    bridge.invoke('samples:add', { scope, text: draft }).then(
      () => {
        setDraft('')
        setError(null)
      },
      (failure: Error) => setError(failure.message),
    )
  }
  return (
    <div className="sample-form">
      <textarea
        rows={4}
        value={draft}
        placeholder={placeholder}
        onChange={(event) => {
          setDraft(event.target.value)
          setError(null)
        }}
      />
      <div className="sample-form-bar">
        <span className={error ? 'row-warning' : 'muted'}>
          {error ?? (words > 0 ? `${words} words${sampleLimitNote(words)}` : `${MIN_SAMPLE_WORDS} to ${MAX_SAMPLE_WORDS.toLocaleString()} words`)}
        </span>
        <span className="spacer" />
        <button type="button" className="button" disabled={words === 0} onClick={add}>
          Add sample
        </button>
      </div>
    </div>
  )
}

function SampleList({ samples, labels }: { samples: WritingSample[]; labels?: Record<string, string> }) {
  if (samples.length === 0) return null
  return (
    <ul className="samples">
      {samples.map((sample) => (
        <li key={sample.id} className="sample">
          <div className="sample-text">{sample.text}</div>
          <div className="sample-meta">
            {labels?.[sample.scope] && <span className="scope-chip is-static">{labels[sample.scope]}</span>}
            <span className="muted">{sample.wordCount} words</span>
          </div>
          <IconButton icon="trash" label="Remove this sample" danger onClick={() => void bridge.invoke('samples:delete', sample.id)} />
        </li>
      ))}
    </ul>
  )
}

function VoiceSection({ settings, update, samples }: { settings: Settings; update: Update; samples: WritingSample[] }) {
  const voiceSamples = samples.filter((sample) => sample.scope === VOICE_SCOPE)
  const readiness = profileReadiness(samples)
  const [profile, setProfile] = useState(settings.voice.profile)
  const [building, setBuilding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setProfile(settings.voice.profile), [settings.voice.profile])

  const build = (): void => {
    setBuilding(true)
    setError(null)
    bridge
      .invoke('voice:buildProfile')
      .then(
        (next) => setProfile(next),
        (failure: Error) => setError(failure.message),
      )
      .finally(() => setBuilding(false))
  }
  const hasProfile = settings.voice.profile.trim() !== ''
  const service = cleanupService(settings)

  return (
    <section className="section">
      <h2>Your voice</h2>
      <p className="section-note">
        Paste a few things you have written yourself: emails, messages, posts. Once there are {MIN_PROFILE_WORDS} words, a short
        description of how you write is made from them. It is used by the “My voice” polish prompt, and in every dictation if you
        switch that on below. Your samples are sent to your cleanup model{service ? ` at ${service}` : ''} when the description is built, and
        with “My voice” until there is one.
      </p>
      <div className="card">
        <SampleList samples={voiceSamples} />
        <SampleForm scope={VOICE_SCOPE} placeholder="Paste something you wrote…" />
        <div className="voice-profile">
          <div className="voice-profile-head">
            <span className="row-title">Voice profile</span>
            <span className="muted">
              {readiness.ready ? `${readiness.words} words of samples` : `${readiness.words} of ${MIN_PROFILE_WORDS} words`}
            </span>
            <span className="spacer" />
            <button type="button" className="button is-primary" disabled={!readiness.ready || building} onClick={build}>
              {building ? 'Building…' : hasProfile ? 'Rebuild' : 'Build my voice profile'}
            </button>
          </div>
          {error && <div className="notice is-bad">{error}</div>}
          <textarea
            rows={5}
            value={profile}
            placeholder={readiness.ready ? 'Build the profile, or describe how you write yourself.' : 'Add samples first, or describe how you write yourself.'}
            onChange={(event) => setProfile(event.target.value)}
            onBlur={() => profile.trim() !== settings.voice.profile && update({ voice: { profile: profile.trim() } })}
          />
        </div>
        <Row
          title="Write my dictations in my voice"
          detail="Folds the profile into each dictation's cleanup and edits a little more freely. No extra wait."
        >
          <Toggle
            checked={settings.voice.applyToDictation}
            label="Write my dictations in my voice"
            onChange={(applyToDictation) => update({ voice: { applyToDictation } })}
          />
        </Row>
      </div>
    </section>
  )
}

function PromptExamples({ settings, samples }: { settings: Settings; samples: WritingSample[] }) {
  const prompts = settings.polish.prompts.filter((prompt) => !prompt.hidden)
  const [promptId, setPromptId] = useState(prompts[0]?.id ?? '')
  const selected = prompts.find((prompt) => prompt.id === promptId) ?? prompts[0]
  if (!selected) return null
  const names = Object.fromEntries(settings.polish.prompts.map((prompt) => [prompt.id, prompt.name]))
  const examples = samples.filter((sample) => sample.scope !== VOICE_SCOPE && names[sample.scope])
  return (
    <section className="section">
      <h2>Examples for polish prompts</h2>
      <p className="section-note">Text that shows the voice a polish prompt should aim for. It is sent with that prompt as an example.</p>
      <div className="card">
        <SampleList samples={examples} labels={names} />
        <div className="sample-target">
          <span className="muted">Example for</span>
          <select value={selected.id} onChange={(event) => setPromptId(event.target.value)}>
            {prompts.map((prompt) => (
              <option key={prompt.id} value={prompt.id}>
                {prompt.name}
              </option>
            ))}
          </select>
        </div>
        <SampleForm key={selected.id} scope={selected.id} placeholder={`Paste an example of what “${selected.name}” should sound like…`} />
      </div>
    </section>
  )
}

const LIMIT_LANGUAGES = LANGUAGES.filter((language) => language.code !== 'auto')

/** Adds one limit to a rule's scope; "App…" asks for the app's name. */
function AddLimit({ scope, onChange }: { scope: PreferenceScope; onChange(scope: PreferenceScope): void }) {
  const [askingApp, setAskingApp] = useState(false)
  if (askingApp) {
    return (
      <input
        className="scope-input"
        autoFocus
        placeholder="App name"
        onBlur={(event) => {
          const app = event.target.value.trim()
          if (app) onChange({ ...scope, app })
          setAskingApp(false)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') setAskingApp(false)
        }}
      />
    )
  }
  return (
    <select
      className="scope-add"
      value=""
      aria-label="Limit where this applies"
      onChange={(event) => {
        const [field, value] = event.target.value.split(':') as [string, string]
        if (field === 'app') setAskingApp(true)
        else if (field === 'category') onChange({ ...scope, category: value as AppCategory })
        else if (field === 'language') onChange({ ...scope, language: value })
        else if (field === 'mode') onChange({ ...scope, mode: value as PreferenceScope['mode'] })
      }}
    >
      <option value="">+ Limit</option>
      {!scope.category && (
        <optgroup label="Kind of app">
          {CATEGORIES.map((category) => (
            <option key={category} value={`category:${category}`}>
              {CATEGORY_LABELS[category].label}
            </option>
          ))}
        </optgroup>
      )}
      {!scope.app && <option value="app:">One app…</option>}
      {!scope.mode && (
        <optgroup label="When">
          <option value="mode:dictation">Dictation</option>
          <option value="mode:writing">Rewrites (command mode, polish)</option>
        </optgroup>
      )}
      {!scope.language && (
        <optgroup label="Language">
          {LIMIT_LANGUAGES.map((language) => (
            <option key={language.code} value={`language:${language.code}`}>
              {language.label}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  )
}

function Rules({ settings, update, recentRule }: { settings: Settings; update: Update; recentRule: RecentRule | null }) {
  const preferences = settings.preferences
  const save = (next: WritingPreference[]): void => update({ preferences: next })
  const edit = (id: string, patch: Partial<WritingPreference>): void =>
    save(preferences.map((preference) => (preference.id === id ? { ...preference, ...patch } : preference)))

  return (
    <section className="section">
      <h2>Standing instructions</h2>
      <p className="section-note">
        Rules such as “never use exclamation marks” or “write dates as 14 March”. They take priority over the tone above. Limit
        one to a kind of app, an app, a language or to dictation or rewrites. You can also say one in command mode with nothing
        selected: “from now on, sign my emails with Best, Sam”.
      </p>
      {recentRule && (
        <div className="notice is-good notice-row">
          <span>{recentRule.message}</span>
          <button type="button" className="button is-quiet" onClick={() => void bridge.invoke('style:undoRule')}>
            Undo
          </button>
        </div>
      )}
      <div className="card">
        {preferences.map((preference) => {
          const scope = normalizeScope(preference.scope)
          const chips = scopeChips(scope)
          return (
            <div key={preference.id} className="preference rule">
              <input
                defaultValue={preference.text}
                placeholder="What should it always do, or never do?"
                onBlur={(event) => event.target.value.trim() !== preference.text && edit(preference.id, { text: event.target.value.trim() })}
                onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
              />
              <div className="scope-chips">
                {chips.length === 0 && <span className="scope-chip is-static">Everywhere</span>}
                {chips.map((chip) => (
                  <span key={chip.field} className="scope-chip">
                    {chip.label}
                    <button
                      type="button"
                      aria-label={`Remove the limit ${chip.label}`}
                      title="Remove this limit"
                      onClick={() => edit(preference.id, { scope: withoutScopeField(scope, chip.field) })}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <AddLimit scope={scope} onChange={(next) => edit(preference.id, { scope: next })} />
              </div>
              <IconButton icon="trash" label="Remove" danger onClick={() => save(preferences.filter((other) => other.id !== preference.id))} />
            </div>
          )
        })}
        <div className="card-action">
          <button type="button" className="button" onClick={() => save([...preferences, { id: crypto.randomUUID(), text: '', scope: {} }])}>
            Add an instruction
          </button>
        </div>
      </div>
    </section>
  )
}
