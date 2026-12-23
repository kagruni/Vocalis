import { useEffect, useState } from 'react'
import { LANGUAGES, MAX_POLISH_PROMPTS, spokenLanguagesPatch } from '@undertone/core/defaults'
import type { PolishPrompt } from '@undertone/core/types'
import { IconButton, Row, Section, Toggle } from '../../components'
import { ShortcutRecorder } from '../../ShortcutRecorder'
import { TextSetting, useAudioInputs, type TabProps } from './fields'

export function DictationTab({ settings, info, update }: TabProps) {
  const devices = useAudioInputs()

  // Settings from a main process that predates `languages` only have `language`.
  const languages = settings.languages ?? (settings.language && settings.language !== 'auto' ? [settings.language] : [])

  const prompts = settings.polish.prompts
  const firstVisiblePrompt = prompts.find((prompt) => !prompt.hidden)
  const savePrompts = (next: PolishPrompt[]): void => update({ polish: { prompts: next } })
  const editPrompt = (id: string, patch: Partial<PolishPrompt>): void =>
    savePrompts(prompts.map((prompt) => (prompt.id === id ? { ...prompt, ...patch } : prompt)))
  const addPrompt = (): void =>
    savePrompts([...prompts, { id: crypto.randomUUID(), name: 'New prompt', instruction: '', shortcut: [] }])

  return (
    <>
      <Section title="Speech">
        <Row
          title="Languages I speak"
          detail="Pick the languages you dictate in. One language is the most accurate; with several, Vocalis detects which one you are speaking."
        >
          <LanguagePicker value={languages} onChange={(languages) => update(spokenLanguagesPatch(languages))} />
        </Row>
        <Row title="Write in" detail="Speak one language and have it written in another. Needs “Clean up dictation” in Models & keys.">
          <select value={settings.translateTo ?? ''} onChange={(event) => update({ translateTo: event.target.value || null })}>
            <option value="">The language I speak</option>
            {LANGUAGES.filter((language) => language.code !== 'auto').map((language) => (
              <option key={language.code} value={language.code}>
                {language.label}
              </option>
            ))}
          </select>
        </Row>
        <Row title="Microphone">
          <select
            value={settings.audio.deviceId ?? ''}
            onChange={(event) => update({ audio: { deviceId: event.target.value || null } })}
          >
            <option value="">System default</option>
            {devices.map((device, index) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label || `Microphone ${index + 1}`}
              </option>
            ))}
          </select>
        </Row>
        <Row title="Sounds" detail="A short tone when recording starts and stops.">
          <Toggle label="Sounds" checked={settings.audio.sounds} onChange={(sounds) => update({ audio: { sounds } })} />
        </Row>
        {info.platform === 'darwin' && (
          <Row title="Mute other audio while dictating" detail="Silences music and videos while recording, so they don't end up in what you say. Never during calls.">
            <Toggle
              label="Mute other audio while dictating"
              checked={settings.audio.muteWhileDictating}
              onChange={(muteWhileDictating) => update({ audio: { muteWhileDictating } })}
            />
          </Row>
        )}
      </Section>

      <Section title="Polish prompts">
        {prompts.map((prompt) => (
          <div key={prompt.id} className={prompt.hidden ? 'prompt is-hidden' : 'prompt'}>
            <div className="prompt-head">
              <TextSetting value={prompt.name} onCommit={(name) => editPrompt(prompt.id, { name: name || 'Untitled' })} placeholder="Name" />
              {prompt.id === firstVisiblePrompt?.id && <span className="badge">runs on the Polish shortcut</span>}
              {prompt.builtin === 'voice' && <span className="badge">uses your voice profile</span>}
              {prompt.hidden && <span className="badge">hidden</span>}
              <span className="spacer" />
              {!prompt.hidden && (
                <ShortcutRecorder
                  value={prompt.shortcut}
                  onChange={(shortcut) => editPrompt(prompt.id, { shortcut })}
                  platform={info.platform}
                  inputAvailable={info.inputAvailable || info.nativeHelper}
                />
              )}
              {prompt.builtin ? (
                <button type="button" className="button is-quiet" onClick={() => editPrompt(prompt.id, { hidden: !prompt.hidden })}>
                  {prompt.hidden ? 'Show' : 'Hide'}
                </button>
              ) : (
                prompts.filter((other) => !other.builtin).length > 1 && (
                  <IconButton icon="trash" label="Remove this prompt" danger onClick={() => savePrompts(prompts.filter((other) => other.id !== prompt.id))} />
                )
              )}
            </div>
            {!prompt.hidden && (
              <TextArea
                value={prompt.instruction}
                onCommit={(instruction) => editPrompt(prompt.id, { instruction })}
                placeholder="What should happen to the text? For example: make it friendlier and shorter."
              />
            )}
          </div>
        ))}
        {prompts.length < MAX_POLISH_PROMPTS && (
          <div className="card-action">
            <button type="button" className="button" onClick={addPrompt}>
              Add a prompt
            </button>
          </div>
        )}
      </Section>
    </>
  )
}

const SPOKEN_LANGUAGES = LANGUAGES.filter((language) => language.code !== 'auto')

/** The languages picked, as removable chips, and a menu to add another. */
function LanguagePicker({ value, onChange }: { value: string[]; onChange(next: string[]): void }) {
  const label = (code: string): string => SPOKEN_LANGUAGES.find((language) => language.code === code)?.label ?? code.toUpperCase()
  const remaining = SPOKEN_LANGUAGES.filter((language) => !value.includes(language.code))
  return (
    <div className="language-picker">
      {value.length === 0 && <span className="scope-chip is-static">Detect automatically</span>}
      {value.map((code) => (
        <span key={code} className="scope-chip">
          {label(code)}
          <button
            type="button"
            aria-label={`Remove ${label(code)}`}
            title="Remove this language"
            onClick={() => onChange(value.filter((other) => other !== code))}
          >
            ×
          </button>
        </span>
      ))}
      {remaining.length > 0 && (
        <select
          className="language-add"
          aria-label="Add a language"
          value=""
          onChange={(event) => {
            if (event.target.value) onChange([...value, event.target.value])
          }}
        >
          <option value="">Add a language…</option>
          {remaining.map((language) => (
            <option key={language.code} value={language.code}>
              {language.label}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

/** A multi-line box that saves when you leave it. */
function TextArea({ value, onCommit, placeholder }: { value: string; onCommit(next: string): void; placeholder?: string }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <textarea
      rows={2}
      value={draft}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => draft.trim() !== value && onCommit(draft.trim())}
    />
  )
}
