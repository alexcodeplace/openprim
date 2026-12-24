import type { FieldDef, FieldType, FormDef, FormError, Result } from './types.js'

const TYPES: ReadonlySet<unknown> = new Set<FieldType>(['text', 'email', 'url', 'tel', 'number', 'textarea', 'select', 'multiselect', 'checkbox', 'radio', 'date', 'hidden'])
const OPTION_TYPES = new Set(['select', 'multiselect', 'radio'])

const hasText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== ''

/** A form that has a mistake in it. `errors` has all of them. */
export class FormDefinitionError extends Error {
  override readonly name = 'FormDefinitionError'
  constructor(readonly errors: readonly FormError[]) { super(errors.map(({ message }) => message).join('; ')) }
}

/** A form in your code. It throws a `FormDefinitionError` when there is a mistake in it. */
export function defineForm(def: FormDef): FormDef {
  const result = parseForm(def)
  if (!result.ok) throw new FormDefinitionError(result.error)
  return result.value
}

/** A form that comes from somewhere else, such as your database: the form, or what is wrong with it. */
export function parseForm(def: FormDef): Result<FormDef, FormError[]> {
  const errors: FormError[] = []
  // What a database gives can have any shape.
  const { id, fields } = (def ?? {}) as Partial<FormDef>

  if (!hasText(id)) {
    errors.push({ code: 'empty-id', message: 'form id must be a non-empty string' })
  }
  if (!Array.isArray(fields) || fields.length === 0) {
    errors.push({ code: 'no-fields', message: 'form must declare at least one field' })
  }

  const seen = new Set<string>()
  for (const field of Array.isArray(fields) ? fields : []) {
    const f = (field ?? {}) as FieldDef
    if (!hasText(f.name)) {
      errors.push({ code: 'missing-name', message: 'field name must be a non-empty string' })
    } else if (seen.has(f.name)) {
      errors.push({ code: 'duplicate-field', field: f.name, message: `duplicate field name: ${f.name}` })
    } else {
      seen.add(f.name)
    }

    if (!hasText(f.label)) {
      errors.push({ code: 'missing-label', field: f.name, message: `field ${f.name} must have a label` })
    }

    if (!TYPES.has(f.type)) {
      errors.push({ code: 'bad-type', field: f.name, message: `field ${f.name} has an unknown type: ${JSON.stringify(f.type)}` })
    }

    if (OPTION_TYPES.has(f.type) && (!Array.isArray(f.options) || f.options.length === 0)) {
      errors.push({ code: 'no-options', field: f.name, message: `field ${f.name} (${f.type}) requires options` })
    }

    if (f.pattern !== undefined) {
      try {
        new RegExp(f.pattern)
      } catch {
        errors.push({ code: 'bad-pattern', field: f.name, message: `field ${f.name} has an invalid pattern source` })
      }
    }
  }

  if (errors.length > 0) return { ok: false, error: errors }
  return { ok: true, value: def }
}
