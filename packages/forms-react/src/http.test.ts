// @vitest-environment node
import { createD1Client } from '@openprim/db/sqlite/d1'
import type { FormDef, StoredSubmission } from '@openprim/forms'
import { handleForms, type HandleFormsOptions } from '@openprim/forms/http'
import { formToken } from '@openprim/forms/receive'
import { formsSchema, pushSchema, type FormsDb } from '@openprim/forms/store'
import { limitVisitors } from '@openprim/util/rate-limit'
import { startD1 } from '@tooling/vitest-config/d1'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { httpForms } from './http.js'

const SITE = 'https://app.example.com', secret = 'a secret for the tests'
const contact: FormDef = { id: 'contact', fields: [{ name: 'email', type: 'email', label: 'Email', required: true }], antispam: { honeypot: 'website', minFillMs: 0 } }
const guarded: FormDef = { ...contact, id: 'guarded', antispam: { challenge: { verify: async (answer) => answer === 'a human' }, challengeField: 'captcha-answer' } }
let db: FormsDb, stop: () => Promise<void>
let user: { userId: string; capabilities: string[] } | null, allowed: boolean, more: Partial<HandleFormsOptions>, messages: StoredSubmission[]

beforeAll(async () => {
  const started = await startD1()
  stop = started.stop
  db = createD1Client(started.binding as Parameters<typeof createD1Client>[0], { schema: formsSchema })
  await pushSchema(db)
}, 120_000)
afterAll(() => stop?.())
beforeEach(() => {
  user = null
  allowed = true
  messages = []
  more = {}
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (init.method === 'POST') headers.set('origin', SITE)
    headers.set('user-agent', 'a browser')
    return handleForms(new Request(new URL(url, SITE), { ...init, headers }), {
      db, origin: SITE, actor: () => user, forms: [contact, guarded], secret, thanks: '/thanks', getIp: () => '192.0.2.1',
      visitorLimit: limitVisitors({ limit: async () => ({ success: allowed }) }, () => '192.0.2.1'), onMessage: (message) => { messages.push(message) }, ...more,
    } as HandleFormsOptions)
  })
})
afterEach(() => vi.unstubAllGlobals())
const client = httpForms('/api/forms')
const filled = async (data: Record<string, unknown>) => ({ ...await formToken(contact, secret), ...data })

it('take in a message, show it and delete it', async () => {
  const sent = await client.submit('contact', await filled({ email: 'ann@example.com' }))
  if (!sent.ok) throw new Error('not saved')
  expect(messages).toMatchObject([{ id: sent.id, spam: false, meta: { ip: '192.0.2.1', userAgent: 'a browser' } }])

  user = { userId: 'eve', capabilities: ['forms.read', 'forms.delete'] }
  await client.submit('contact', await filled({ email: 'bot@example.com', website: 'x' }))
  expect(await client.list('contact')).toMatchObject({ items: [{ id: sent.id, data: { email: 'ann@example.com' } }], nextCursor: null })
  const first = await client.list('contact', { includeSpam: true, limit: 1.5 })
  const second = await client.list('contact', { includeSpam: true, cursor: first.nextCursor! })
  expect([first.items.length, second.nextCursor]).toEqual([1, null])
  expect([...first.items, ...second.items].map(({ spam }) => spam).sort()).toEqual([false, true])
  await client.delete('contact', sent.id)
  expect((await client.list('contact')).items).toEqual([])
})

it('save a message once that was sent twice, and believe a captcha', async () => {
  const data = await filled({ email: 'twice@example.com' })
  const [first, second] = [await client.submit('contact', data), await client.submit('contact', data)]
  expect(first).toMatchObject({ ok: true })
  expect(second).toEqual(first)
  expect(messages).toHaveLength(1)
  await client.submit('guarded', { email: 'ann@example.com', 'captcha-answer': 'a human' })
  await client.submit('guarded', { email: 'bot@example.com' })
  expect(messages.slice(1).map(({ spam }) => spam)).toEqual([false, true])
})

it('say which field was wrong, and save nothing', async () => {
  expect(await client.submit('contact', await filled({ email: 'nobody' }))).toMatchObject({ ok: false, errors: [{ field: 'email' }] })
  await expect(client.submit('jobs', {})).rejects.toMatchObject({ code: 'FORM_NOT_FOUND', status: 404 })
  expect(messages).toEqual([])
})

it('keep the messages from visitors, and visitors from sending too many', async () => {
  await expect(client.list('contact')).rejects.toMatchObject({ code: 'INVALID_SESSION' })
  user = { userId: 'bob', capabilities: ['forms.read'] }
  await expect(client.delete('contact', crypto.randomUUID())).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  await expect(client.delete('contact', 'x')).rejects.toMatchObject({ code: 'INVALID_INPUT', fields: [{ field: 'id' }] })
  await expect(client.list('contact', { cursor: 'x' })).rejects.toMatchObject({ code: 'FORMS_INVALID_CURSOR' })
  allowed = false
  await expect(client.submit('contact', await filled({ email: 'ann@example.com' }))).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 })
})

it('thank the visitor also when your email fails, and take in nothing without forms', async () => {
  const report = vi.fn()
  more = { report, onMessage: () => { throw new Error('no mail today') } }
  expect(await client.submit('contact', await filled({ email: 'late@example.com' }))).toMatchObject({ ok: true })
  expect(report).toHaveBeenCalledOnce()
  more = { forms: undefined }
  await expect(client.submit('contact', await filled({ email: 'ann@example.com' }))).rejects.toMatchObject({ code: 'NOT_OFFERED' })
})
