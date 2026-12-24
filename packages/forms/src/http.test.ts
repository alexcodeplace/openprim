import { limitVisitors } from '@openprim/util/rate-limit'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { handleForms, type HandleFormsOptions } from './http.js'
import { formToken, readBack } from './receive.js'
import { formSubmissions, formsSchema } from './schema.js'
import { pushSchema } from './store.js'
import type { FormDef, StoredSubmission } from './types.js'

// The calls of `httpForms` are tested in forms-react, against the client itself. These are the forms that a browser sends without JavaScript.
const SITE = 'https://example.com', secret = 'a-long-secret-for-tests'
const db = createPgliteClient({ schema: formsSchema })
const contact: FormDef = {
  id: 'contact', antispam: { challenge: { verify: async (answer) => answer === 'a human' }, challengeField: 'captcha-answer' },
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'tags', type: 'multiselect', label: 'Tags', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { name: 'news', type: 'checkbox', label: 'News' },
  ],
}
let messages: StoredSubmission[], allowed: boolean
beforeAll(() => pushSchema(db))
beforeEach(async () => {
  await db.delete(formSubmissions)
  messages = []
  allowed = true
})
afterAll(() => db.$client.close())

const options = (): HandleFormsOptions => ({
  db, origin: SITE, forms: [contact], secret, thanks: '/thanks',
  actor: (answer) => { answer.append('set-cookie', 'session=new'); return null },
  visitorLimit: limitVisitors({ limit: async () => ({ success: allowed }) }, () => '192.0.2.1'),
  onMessage: (message) => { messages.push(message) },
})
function send(fields: Record<string, string | string[]>, { multipart = false, headers = {}, at = SITE }: { multipart?: boolean; headers?: Record<string, string>; at?: string } = {}) {
  const body = multipart ? new FormData() : new URLSearchParams()
  for (const [name, value] of Object.entries({ _form: 'contact', ...fields })) for (const each of [value].flat()) body.append(name, each)
  return handleForms(new Request(`${at}/api/forms`, { method: 'POST', body, headers: { origin: SITE, referer: `${SITE}/contact`, 'user-agent': 'Browser', ...headers } }), options())
}
/** The page of the form, as it is loaded after this answer. */
const after = (response: Response) => readBack(new Request(`${SITE}/contact`, { headers: { cookie: response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ') } }))

it('saves the form and goes to the page that says thanks', async () => {
  for (const multipart of [false, true]) {
    const response = await send({ ...await formToken(contact, secret), email: 'ada@example.com', tags: ['a', 'b'], news: 'on', 'captcha-answer': 'a human' }, { multipart })
    expect([response.status, response.headers.get('location'), response.headers.getSetCookie()]).toEqual([303, '/thanks', ['session=new']])
  }
  expect(messages).toHaveLength(2)
  expect(messages[0]).toMatchObject({ formId: 'contact', spam: false, data: { email: 'ada@example.com', tags: ['a', 'b'], news: true }, meta: { userAgent: 'Browser', ref: `${SITE}/contact` } })
  expect(messages[0]!.data).not.toHaveProperty('captcha-answer')
})

it('saves a double click once, and keeps for review what no human answered', async () => {
  const fields = { ...await formToken(contact, secret), email: 'ada@example.com' }
  for (let time = 1; time <= 2; time++) expect((await send(fields)).headers.get('location')).toBe('/thanks')
  expect(messages.map(({ spam }) => spam)).toEqual([true])
})

it('goes back to the form with what was wrong and what was typed', async () => {
  const response = await send({ email: 'ada', tags: 'b' })
  expect([response.status, response.headers.get('location')]).toEqual([303, '/contact'])
  expect(after(response)).toMatchObject({ form: 'contact', errors: [{ field: 'email', code: 'type' }], values: { email: 'ada', tags: 'b' } })

  allowed = false
  expect(after(await send({ email: 'ada@example.com' }))).toMatchObject({ errors: [{ field: '', message: expect.stringContaining('too often') }], values: { email: 'ada@example.com' } })
  allowed = true
  expect(after(await send({ _form: 'jobs' }))).toMatchObject({ errors: [{ field: '', message: 'This form is not there any more.' }], values: {} })
  expect(after(await send({ email: 'x'.repeat(2 * 1024 * 1024) }))?.errors).toMatchObject([{ field: '', message: 'This is too much at once.' }])
  expect(messages).toEqual([])
})

it('finds the page of the form behind a proxy, and goes to no foreign one', async () => {
  const at = 'http://127.0.0.1:3000'
  expect((await send({ email: 'ada' }, { at })).headers.get('location')).toBe('/contact')
  expect((await send({ email: 'ada' }, { at, headers: { referer: 'https://evil.example/contact' } })).headers.get('location')).toBe('/')
})

it('takes no form from another website', async () => {
  const response = await send({ email: 'ada@example.com' }, { headers: { origin: 'https://evil.example' } })
  expect([response.status, response.headers.get('location')]).toEqual([403, null])
  expect(messages).toEqual([])
})

it('needs a limit and a page that says thanks', async () => {
  for (const missing of ['visitorLimit', 'thanks']) {
    await expect(handleForms(new Request(SITE), { ...options(), [missing]: undefined } as HandleFormsOptions)).rejects.toThrow(missing)
  }
})
