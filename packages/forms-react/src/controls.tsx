import type { FieldDef } from '@openprim/forms'
import { Field, Input, Textarea, useFieldControl } from '@openprim/ui-primitives'
import { useId } from 'react'

// The browser has all of these itself, so they also work without JavaScript, and what somebody chose before it came is not lost.

export interface ControlProps {
  field: FieldDef
  /** What is in it at first. */
  value: unknown
  error?: string
}

const listOf = (value: unknown) => (value === undefined || value === '' ? [] : [value].flat().map(String))

function Choose({ options = [], value }: { options: FieldDef['options']; value: string }) {
  const field = useFieldControl()
  return (
    <select
      id={field?.id}
      name={field?.name}
      required={field?.required}
      defaultValue={value}
      aria-describedby={field?.describedBy}
      aria-invalid={field?.invalid || undefined}
      className="min-h-[var(--openprim-touch-min)] w-full rounded-md border border-border bg-surface px-3 py-2 text-base text-fg"
    >
      <option value="">Select…</option>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  )
}

/** One box, or several with a name for all of them. */
function Boxes({ field, value, error }: ControlProps) {
  const id = useId()
  const chosen = listOf(value)
  const alone = field.type === 'checkbox'
  const star = field.required ? <span aria-hidden="true"> *</span> : null
  const about = { 'aria-describedby': error ? `${id}-error` : undefined, 'aria-invalid': error ? true : undefined }
  const box = (option: { value: string; label: string }, type: 'checkbox' | 'radio', checked: boolean) => (
    <label key={option.value} className="flex min-h-[var(--openprim-touch-min)] items-center gap-2 text-sm text-fg">
      <input type={type} name={field.name} value={option.value} defaultChecked={checked} required={field.type !== 'multiselect' && field.required} {...(alone ? about : {})} />
      <span>{option.label}{alone ? star : null}</span>
    </label>
  )
  const problem = error ? <span id={`${id}-error`} role="alert" className="text-sm text-danger">{error}</span> : null
  if (alone) return <div className="flex flex-col">{box({ value: 'on', label: field.label }, 'checkbox', chosen.length > 0 && value !== false)}{problem}</div>
  return (
    <fieldset role={field.type === 'radio' ? 'radiogroup' : undefined} aria-labelledby={`${id}-name`} {...about} className="flex flex-col">
      <legend id={`${id}-name`} className="text-sm font-medium text-fg">{field.label}{star}</legend>
      {(field.options ?? []).map((option) => box(option, field.type === 'radio' ? 'radio' : 'checkbox', chosen.includes(option.value)))}
      {problem}
    </fieldset>
  )
}

export function Control({ field, value, error }: ControlProps) {
  const text = listOf(value)[0] ?? ''
  switch (field.type) {
    case 'hidden':
      return <input type="hidden" name={field.name} value={text} />
    case 'checkbox':
    case 'radio':
    case 'multiselect':
      return <Boxes field={field} value={value} error={error} />
    default:
      return (
        <Field label={field.label} name={field.name} required={field.required} error={error}>
          {field.type === 'textarea' ? <Textarea required={field.required} defaultValue={text} />
            : field.type === 'select' ? <Choose options={field.options} value={text} />
            : <Input type={field.type} required={field.required} defaultValue={text} step={field.type === 'number' ? 'any' : undefined} />}
        </Field>
      )
  }
}
