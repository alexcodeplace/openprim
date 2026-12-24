import { Field, Input, Select } from '@openprim/ui-primitives'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useShell } from '../editor/shell'
import type { Preset } from '../types'
import { useTyping } from './typing'

/** Settings that belong together, behind a title that opens and closes them. */
export function SettingsGroup({ title, isOpen = false, children }: { readonly title: string; readonly isOpen?: boolean; readonly children: ReactNode }) {
  return (
    <details className="blocks-settings-group" open={isOpen}>
      <summary>{title}</summary>
      <div className="blocks-settings-fields">{children}</div>
    </details>
  )
}

export interface TextSettingProps {
  readonly label: string
  readonly hint?: string
  readonly value: string
  readonly inputMode?: 'text' | 'numeric' | 'decimal' | 'url'
  /** Spaces at the start and the end count, as in what stands between two names. */
  readonly keepsSpaces?: boolean
  /** With every letter, so it also gets what is not complete yet. */
  onChange(value: string): void
}

/** A line of text. */
export function TextSetting({ label, hint, value, inputMode, keepsSpaces = false, onChange }: TextSettingProps) {
  const typing = useTyping(value)
  return (
    <Field label={label} {...(hint ? { hint } : {})}>
      <Input
        size="sm"
        data-saves-letters=""
        value={typing.shown}
        inputMode={inputMode}
        onValueChange={(typed) => {
          typing.type(typed)
          const next = keepsSpaces ? typed : typed.trim()
          if (next !== value) typing.save(() => onChange(next))
        }}
        onBlur={typing.end}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          typing.end()
        }}
      />
    </Field>
  )
}

/** Either a choice of the theme, by its slug, or an own value. Both are empty when nothing is set. */
export interface PresetValue {
  readonly slug: string
  readonly own: string
}

const NOTHING: PresetValue = { slug: '', own: '' }
const OWN = ' own'

export interface PresetSettingProps {
  readonly label: string
  readonly presets: readonly Preset[]
  readonly value: PresetValue
  onChange(value: PresetValue): void
}

/** A size, a font or a shadow: one of the theme, or an own one. */
export function PresetSetting({ label, presets, value, onChange }: PresetSettingProps) {
  const { words } = useShell()
  const [isOwn, setOwn] = useState(value.own !== '')
  const chosen = isOwn || value.own ? OWN : value.slug
  const isKnown = value.slug === '' || presets.some(({ slug }) => slug === value.slug)
  return (
    <div className="blocks-setting">
      <Select
        label={label}
        value={chosen}
        options={[
          { value: '', label: words.standard },
          ...presets.map(({ slug, name }) => ({ value: slug, label: name })),
          ...(isKnown ? [] : [{ value: value.slug, label: value.slug }]),
          { value: OWN, label: words.ownValue },
        ]}
        onValueChange={(next) => {
          setOwn(next === OWN)
          if (next !== OWN) onChange({ slug: next, own: '' })
        }}
      />
      {chosen === OWN ? (
        <TextSetting
          label={`${label}: ${words.ownValue}`}
          hint={words.sizeHint}
          value={value.own}
          onChange={(own) => {
            // The field stays when somebody empties it.
            setOwn(true)
            onChange({ slug: '', own })
          }}
        />
      ) : null}
    </div>
  )
}

const HEX = /^#[\da-f]{6}$/i

/** A color of the theme, or an own one. */
export function ColorSetting({ label, presets, value, onChange }: PresetSettingProps) {
  const { words } = useShell()
  const id = useId()
  const own = useRef<HTMLInputElement>(null)
  const latest = useRef(onChange)
  useEffect(() => { latest.current = onChange })
  // The event of the browser: React's one comes for every color the mouse goes over.
  useEffect(() => {
    const input = own.current
    const done = () => latest.current({ slug: '', own: input?.value ?? '' })
    input?.addEventListener('change', done)
    return () => input?.removeEventListener('change', done)
  }, [])
  const shown = HEX.test(value.own) ? value.own : '#000000'
  useEffect(() => { if (own.current) own.current.value = shown }, [shown])
  return (
    <div role="group" aria-labelledby={id} className="blocks-setting">
      <span id={id} className="blocks-setting-label">{label}</span>
      <div className="blocks-swatches">
        <button type="button" className="blocks-swatch blocks-swatch-none" aria-pressed={!value.slug && !value.own} aria-label={words.noColor} title={words.noColor} onClick={() => onChange(NOTHING)} />
        {presets.map((preset) => (
          <button
            key={preset.slug}
            type="button"
            className="blocks-swatch"
            aria-pressed={value.slug === preset.slug}
            aria-label={preset.name}
            title={preset.name}
            style={{ background: preset.value }}
            onClick={() => onChange({ slug: preset.slug, own: '' })}
          />
        ))}
        <input ref={own} type="color" className="blocks-swatch" data-chosen={value.own ? '' : undefined} aria-label={`${label}: ${words.ownColor}`} title={words.ownColor} defaultValue={shown} />
      </div>
    </div>
  )
}
