import { describe, expect, it } from 'vitest'
import { FormDefinitionError, defineForm, parseForm } from './define.js'
import type { FormDef } from './types.js'
import { validateSubmission } from './validate.js'

const base: FormDef = {
  id: 'contact',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'msg', type: 'textarea', label: 'Message' },
  ],
}

describe('defineForm', () => {
  it('gives back the form, and throws all mistakes at once', () => {
    expect(defineForm(base)).toBe(base)
    expect(() => defineForm({ id: '', fields: [] })).toThrow(FormDefinitionError)
    expect(() => defineForm({ id: '', fields: [] })).toThrow('form id must be a non-empty string; form must declare at least one field')
  })
})

describe('parseForm', () => {
  it('accepts a valid definition and echoes it', () => {
    const r = parseForm(base)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.id).toBe('contact')
  })

  it('rejects an empty id', () => {
    const r = parseForm({ ...base, id: '' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.code === 'empty-id')).toBe(true)
  })

  it('rejects no fields', () => {
    const r = parseForm({ ...base, fields: [] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.code === 'no-fields')).toBe(true)
  })

  it('rejects duplicate field names', () => {
    const r = parseForm({
      ...base,
      fields: [
        { name: 'email', type: 'email', label: 'A' },
        { name: 'email', type: 'text', label: 'B' },
      ],
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.code === 'duplicate-field' && e.field === 'email')).toBe(true)
  })

  it('rejects select/radio/multiselect without options', () => {
    const r = parseForm({
      ...base,
      fields: [{ name: 'plan', type: 'select', label: 'Plan' }],
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.code === 'no-options' && e.field === 'plan')).toBe(true)
  })

  it('takes a field with a type that it does not know as text', () => {
    for (const type of ['txt', undefined]) {
      const def = { id: 'contact', fields: [{ name: 'code', type, label: 'Code', required: true, max: 3 }] } as unknown as FormDef
      expect(parseForm(def)).toEqual({ ok: true, value: def })
      expect(defineForm(def)).toBe(def)
      expect(validateSubmission(def, { code: 'A1' })).toEqual({ ok: true, value: { code: 'A1' } })
      expect(validateSubmission(def, { code: 'A123' })).toMatchObject({ ok: false, error: [{ field: 'code', code: 'max' }] })
    }
  })

  it('rejects an invalid pattern source', () => {
    const r = parseForm({
      ...base,
      fields: [{ name: 'code', type: 'text', label: 'Code', pattern: '([' }],
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.code === 'bad-pattern' && e.field === 'code')).toBe(true)
  })

  it('says what is wrong with anything that a database gives, and never throws', () => {
    for (const def of [null, undefined, 'contact', [], { id: 7, fields: {} }, { id: 'contact', fields: null }, { id: 'contact', fields: 'email' }]) {
      const r = parseForm(def as unknown as FormDef)
      expect(r).toMatchObject({ ok: false, error: expect.arrayContaining([expect.objectContaining({ code: 'no-fields' })]) })
    }
    const r = parseForm({ id: 'contact', fields: [null, { name: 1, type: 'text', label: 2 }, { name: 'plan', type: 'select', label: 'Plan', options: {} }] } as unknown as FormDef)
    expect(r.ok ? [] : r.error.map(({ code }) => code)).toEqual(['missing-name', 'missing-label', 'missing-name', 'missing-label', 'no-options'])
  })
})
