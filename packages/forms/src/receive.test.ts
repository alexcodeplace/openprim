import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { pglite } from '../../db/src/postgres/pglite.js'
import { backWithErrors, formToken, readBack, receiveForm, type ReceivedForm } from './receive.js'
import { formSubmissions, formsSchema } from './schema.js'
import { dbSubmissions, listSubmissions, pushSchema } from './store.js'
import type { FormDef } from './types.js'

const db = pglite(formsSchema), store = dbSubmissions(db), secret = 'a-long-secret-for-tests'
const form: FormDef = {
  id: 'contact', antispam: { honeypot: 'website', minFillMs: 2000 },
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'tags', type: 'multiselect', label: 'Tags', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { name: 'message', type: 'textarea', label: 'Message' },
  ],
}
beforeAll(() => pushSchema(db))
beforeEach(async () => { await db.delete(formSubmissions) })
afterAll(() => db.$client.close())

function posted(fields: Record<string, string | string[]>, headers: Record<string, string> = {}) {
  const body = new URLSearchParams()
  for (const [name, value] of Object.entries(fields)) for (const each of [value].flat()) body.append(name, each)
  return new Request('https://example.com/contact', { method: 'POST', body, headers })
}
const receive = (request: Request) => receiveForm(request, { form, store, secret, ip: '203.0.113.7' })
const hidden = () => formToken(form, secret, Date.now() - 5000)

it('saves a posted form with who sent it', async () => {
  const headers = { 'user-agent': 'Browser', referer: 'https://example.com/contact' }
  const result = await receive(posted({ ...await hidden(), email: 'ada@example.com', tags: ['a', 'b'] }, headers))
  expect(result).toMatchObject({ ok: true, repeated: false, value: {
    formId: 'contact', spam: false, data: { email: 'ada@example.com', tags: ['a', 'b'] },
    meta: { ip: '203.0.113.7', userAgent: 'Browser', ref: 'https://example.com/contact' },
  } })
})

it('takes JSON too', async () => {
  const request = new Request('https://example.com/contact', {
    method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ ...await hidden(), email: 'ada@example.com' }),
  })
  expect(await receive(request)).toMatchObject({ ok: true, value: { spam: false, data: { email: 'ada@example.com' } } })
})

it('saves a double click once', async () => {
  const fields = { ...await hidden(), email: 'ada@example.com' }
  const results = await Promise.all([receive(posted(fields)), receive(posted(fields))]) as Extract<ReceivedForm, { ok: true }>[]
  expect(results.map(({ repeated }) => repeated).sort()).toEqual([false, true])
  expect((await listSubmissions(db, { userId: 'admin', capabilities: ['forms.read'] }, 'contact')).items).toHaveLength(1)
})

it('takes no id from somebody else', async () => {
  const other = await formToken({ id: 'survey' }, secret, Date.now() - 5000), id = crypto.randomUUID()
  await store.record({ id, formId: 'contact', data: { email: 'secret@example.com' } })
  for (const key of [other._key!, `${id}.wrong`, id, '']) {
    const result = await receive(posted({ ...await hidden(), _key: key, email: 'secret@example.com' }))
    expect(result).toMatchObject({ ok: true, repeated: false })
    expect(result.ok && result.value.id).not.toBe(id)
  }
})

it('keeps a form for review that was filled in too fast', async () => {
  expect(await receive(posted({ ...await formToken(form, secret), email: 'ada@example.com' }))).toMatchObject({ ok: true, value: { spam: true } })
})

it('says what is wrong, with what was typed in the fields of the form', async () => {
  const result = await receive(posted({ ...await hidden(), email: 'ada', tags: ['a'], message: 'Hello', other: 'x' }))
  expect(result).toMatchObject({ ok: false, form: 'contact', errors: [{ field: 'email', code: 'type' }], values: { email: 'ada', message: 'Hello' } })
  expect((await listSubmissions(db, { userId: 'admin', capabilities: ['forms.read'] }, 'contact')).items).toEqual([])
  const empty = new Request('https://example.com/contact', { method: 'POST', body: 'no form', headers: { 'content-type': 'text/plain' } })
  expect(await receive(empty)).toMatchObject({ ok: false, errors: [{ code: 'type' }], values: {} })
})

const back = { errors: [{ field: 'email', code: 'type' as const, message: 'email must be a valid email' }], values: { email: 'ada; "x" é', message: 'Hello' } }
const next = (response: Response) => new Request('https://example.com/contact', { headers: { cookie: `a=b; ${response.headers.get('set-cookie')!.split(';')[0]}` } })

it('goes back to the form with what was typed', () => {
  const response = backWithErrors(posted({}, { referer: 'https://example.com/contact?from=ad' }), back)
  expect([response.status, response.headers.get('location')]).toEqual([303, '/contact?from=ad'])
  expect(response.headers.get('set-cookie')).toMatch(/; HttpOnly; SameSite=Lax; Secure$/)
  expect(readBack(next(response))).toEqual({ ...back, clearCookie: 'form_back=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure' })
})

it('knows behind a proxy that the visitor uses https', () => {
  const send = (headers: Record<string, string>) => {
    const request = new Request('http://example.com/contact', { method: 'POST', body: '', headers: { referer: 'https://example.com/contact', ...headers } })
    const response = backWithErrors(request, back)
    return [response.headers.get('location'), response.headers.get('set-cookie')!.endsWith('; Secure')]
  }
  expect(send({ 'x-forwarded-proto': 'https' })).toEqual(['/contact', true])
  expect(send({ origin: 'https://example.com' })).toEqual(['/contact', true])
  expect(send({ 'x-forwarded-proto': 'https, http' })).toEqual(['/contact', true])
  expect(send({ origin: 'http://example.com', referer: 'http://example.com/contact' })).toEqual(['/contact', false])
  expect(send({ 'x-forwarded-proto': 'http, https', referer: 'http://example.com/contact' })).toEqual(['/contact', false])
  // What another site says about itself counts for nothing here.
  expect(send({ origin: 'https://evil.example', referer: 'https://evil.example/contact' })).toEqual(['/', false])
  expect(send({ 'x-forwarded-proto': 'https', referer: 'https://evil.example/contact' })).toEqual(['/', true])
})

it('goes back only to a page of this site', () => {
  expect(backWithErrors(posted({}, { referer: 'https://evil.example/' }), back).headers.get('location')).toBe('/')
  expect(backWithErrors(posted({}, { referer: 'https://example.com//evil.example/a?b=1' }), back).headers.get('location')).toBe('/evil.example/a?b=1')
  expect(backWithErrors(posted({}), back, '/de/kontakt').headers.get('location')).toBe('/de/kontakt')
})

it('leaves out a text that is too long for a cookie', () => {
  const response = backWithErrors(posted({}), { ...back, values: { ...back.values, message: 'é'.repeat(5000) } })
  expect(response.headers.get('set-cookie')!.length).toBeLessThan(4096)
  expect(readBack(next(response))).toMatchObject({ errors: back.errors, values: { email: back.values.email } })
})

it('fits into a cookie with very many errors, too', () => {
  const errors = Array.from({ length: 200 }, (_, index) => ({ field: `field${index}`, code: 'required' as const, message: `field${index} is required` }))
  const response = backWithErrors(posted({}), { form: 'contact', errors, values: {} })
  expect(response.headers.get('set-cookie')!.length).toBeLessThan(4096)
  expect(readBack(next(response))).toMatchObject({ form: 'contact', values: {} })
  expect(readBack(next(response))!.errors[0]).toEqual(errors[0])
})

it('does not take two files for a text', async () => {
  const body = new FormData()
  for (const [name, value] of Object.entries({ ...await hidden(), email: 'ada@example.com' })) body.append(name, value)
  for (const name of ['a.txt', 'b.txt']) body.append('message', new File(['x'], name))
  const result = await receive(new Request('https://example.com/contact', { method: 'POST', body }))
  expect(result).toMatchObject({ ok: false, errors: [{ field: 'message', code: 'type' }], values: { email: 'ada@example.com', message: [] } })
})

it('reads nothing from a cookie that it did not write', () => {
  for (const cookie of ['', 'form_back=x', 'form_back=%7B%7D', `form_back=${encodeURIComponent('{"errors":[1],"values":{}}')}`]) {
    expect(readBack(new Request('https://example.com/', { headers: { cookie } }))).toBeNull()
  }
})
