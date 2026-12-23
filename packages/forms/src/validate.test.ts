import { describe, expect, it } from 'vitest'
import { validateSubmission } from './validate.js'
import type { FormDef } from './types.js'

const form: FormDef = {
  id: 'signup',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'name', type: 'text', label: 'Name', min: 2, max: 5 },
    { name: 'age', type: 'number', label: 'Age', min: 18, max: 120 },
    { name: 'plan', type: 'select', label: 'Plan', options: [{ value: 'free', label: 'Free' }, { value: 'pro', label: 'Pro' }] },
    { name: 'tags', type: 'multiselect', label: 'Tags', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], max: 2 },
    { name: 'subscribe', type: 'checkbox', label: 'Subscribe' },
  ],
}

describe('validateSubmission', () => {
  it('accepts a clean submission and coerces by type', () => {
    const r = validateSubmission(form, { email: 'a@b.co', name: 'Jo', age: '20', plan: 'pro', tags: ['a'], subscribe: 'on' })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.age).toBe(20) // coerced to number
      expect(r.value.tags).toEqual(['a'])
      expect(r.value.subscribe).toBe(true)
    }
  })

  it('DROPS undeclared keys — never echoes raw input', () => {
    const r = validateSubmission(form, { email: 'a@b.co', evil: 'INJECT', __proto__: 'x' })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect('evil' in r.value).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(r.value, 'evil')).toBe(false)
    }
  })

  it('accepts only web addresses in a url field', () => {
    const site: FormDef = { id: 's', fields: [{ name: 'site', type: 'url', label: 'Site' }] }
    expect(validateSubmission(site, { site: 'https://example.com/a?b=1' }).ok).toBe(true)
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'not a url']) {
      const r = validateSubmission(site, { site: url })
      expect(r.ok ? [] : r.error.map((e) => [e.field, e.code])).toEqual([['site', 'type']])
    }
  })

  it('errors on a missing required field', () => {
    const r = validateSubmission(form, { name: 'Jo' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.field === 'email' && e.code === 'required')).toBe(true)
  })

  it('errors on a non-numeric number field (NaN guard)', () => {
    const r = validateSubmission(form, { email: 'a@b.co', age: 'not-a-number' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.field === 'age' && e.code === 'type')).toBe(true)
  })

  it('refuses files and objects in every field that keeps a value', () => {
    const types = ['text', 'email', 'url', 'tel', 'number', 'select', 'date', 'hidden', 'multiselect'] as const
    const all: FormDef = { id: 'all', fields: types.map((type) => ({ name: type, type, label: type, options: [{ value: 'a', label: 'A' }] })) }
    const odd = { toString: 1, valueOf: 1 }
    for (const value of [odd, [odd], [['a']], new File(['x'], 'cv.pdf')]) {
      const r = validateSubmission(all, Object.fromEntries(types.map((type) => [type, value])))
      expect(r.ok ? [] : r.error.map((e) => [e.field, e.code])).toEqual(types.map((type) => [type, 'type']))
    }
    const unused = new FormData()
    unused.append('text', new File([], ''))
    expect(validateSubmission(all, unused)).toEqual({ ok: true, value: {} })
  })

  it('does not take spaces for the number zero', () => {
    expect(validateSubmission(form, { email: 'a@b.co', age: '  ' })).toMatchObject({ ok: false, error: [{ field: 'age', code: 'type' }] })
  })

  it('checks a very long address quickly', () => {
    const mail = (email: string) => validateSubmission(form, { email })
    for (const email of ['a@b.co', 'a.b@c.d.e', 'a@b..c']) expect(mail(email).ok).toBe(true)
    for (const email of ['a@b', 'a@.b', 'a@b.', 'a@b@c.d', 'a b@c.d']) expect(mail(email).ok).toBe(false)
    const started = performance.now()
    expect(mail(`a@${'.'.repeat(99_990)}@`).ok).toBe(false)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('enforces number min/max', () => {
    const r = validateSubmission(form, { email: 'a@b.co', age: '5' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.field === 'age' && e.code === 'min')).toBe(true)
  })

  it('enforces text length min/max', () => {
    const r = validateSubmission(form, { email: 'a@b.co', name: 'TooLongName' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.field === 'name' && e.code === 'max')).toBe(true)
  })

  it.each([
    ['email', 'a@b.co', 'someone@example.com'],
    ['url', 'https://a.co', 'https://example.com/a/long/path'],
    ['tel', '12345678', '+31 20 123 4567 890'],
  ] as const)('enforces the length of %s fields', (type, good, long) => {
    const limited: FormDef = { id: 'l', fields: [{ name: 'x', type, label: 'X', min: 6, max: 12 }] }
    expect(validateSubmission(limited, { x: good })).toEqual({ ok: true, value: { x: good } })
    expect(validateSubmission(limited, { x: long })).toMatchObject({ ok: false, error: [{ field: 'x', code: 'max' }] })
    expect(validateSubmission(limited, { x: 'a@b.c' })).toMatchObject({ ok: false, error: [{ field: 'x', code: 'min' }] })
  })

  it('rejects an out-of-set select option', () => {
    const r = validateSubmission(form, { email: 'a@b.co', plan: 'enterprise' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.field === 'plan' && e.code === 'option')).toBe(true)
  })

  it('rejects a malformed email (type)', () => {
    const r = validateSubmission(form, { email: 'not-an-email' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.field === 'email' && e.code === 'type')).toBe(true)
  })

  it('enforces pattern when provided', () => {
    const patForm: FormDef = { id: 'p', fields: [{ name: 'zip', type: 'text', label: 'Zip', pattern: '^\\d{5}$' }] }
    const bad = validateSubmission(patForm, { zip: 'abc' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error.some((e) => e.field === 'zip' && e.code === 'pattern')).toBe(true)
    const good = validateSubmission(patForm, { zip: '12345' })
    expect(good.ok).toBe(true)
  })

  it('reads FormData — multiselect via getAll, checkbox via presence', () => {
    const fd = new FormData()
    fd.append('email', 'a@b.co')
    fd.append('tags', 'a')
    fd.append('tags', 'b')
    fd.append('subscribe', 'on')
    const r = validateSubmission(form, fd)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.tags).toEqual(['a', 'b'])
      expect(r.value.subscribe).toBe(true)
    }
  })

  it('checkbox absent in FormData => false (not required)', () => {
    const fd = new FormData()
    fd.append('email', 'a@b.co')
    const r = validateSubmission(form, fd)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.subscribe).toBe(false)
  })

  it('enforces multiselect max count', () => {
    const r = validateSubmission(form, { email: 'a@b.co', tags: ['a', 'b', 'a'] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.some((e) => e.field === 'tags' && e.code === 'max')).toBe(true)
  })

  it('SECURITY: an out-of-set option error NEVER echoes the submitted value', () => {
    // pins the security-guard no-echo fix: an attacker-controlled option
    // value must not be reflected in the error message (stored-XSS / log-injection floor).
    const sentinel = '<script>alert(1)</script>'
    const sel = validateSubmission(form, { email: 'a@b.co', plan: sentinel })
    expect(sel.ok).toBe(false)
    if (!sel.ok) {
      const e = sel.error.find((x) => x.field === 'plan' && x.code === 'option')
      expect(e).toBeDefined()
      expect(e!.message).not.toContain(sentinel)
    }
    const multi = validateSubmission(form, { email: 'a@b.co', tags: [sentinel] })
    expect(multi.ok).toBe(false)
    if (!multi.ok) {
      const e = multi.error.find((x) => x.field === 'tags' && x.code === 'option')
      expect(e).toBeDefined()
      expect(e!.message).not.toContain(sentinel)
    }
  })

  it('payload-size floor: a free-text field with no explicit max rejects an over-default value', () => {
    const capForm: FormDef = { id: 'cap', fields: [{ name: 'bio', type: 'textarea', label: 'Bio' }] }
    const oversized = 'x'.repeat(100_001)
    const bad = validateSubmission(capForm, { bio: oversized })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error.some((e) => e.field === 'bio' && e.code === 'max')).toBe(true)
    // a normal-length value still passes — the default cap is generous, not restrictive
    const ok = validateSubmission(capForm, { bio: 'hello' })
    expect(ok.ok).toBe(true)
  })
})
