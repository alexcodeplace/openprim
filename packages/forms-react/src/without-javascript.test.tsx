// @vitest-environment node
import { createD1Client } from '@openprim/db/sqlite/d1'
import type { FormDef, StoredSubmission } from '@openprim/forms'
import { handleForms } from '@openprim/forms/http'
import { formToken, readBack } from '@openprim/forms/receive'
import { formsSchema, pushSchema, type FormsDb } from '@openprim/forms/store'
import { limitVisitors } from '@openprim/util/rate-limit'
import { startD1 } from '@tooling/vitest-config/d1'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { FormRenderer } from './FormRenderer.js'

const SITE = 'https://app.example.com', secret = 'a secret for the tests'
const contact: FormDef = {
  id: 'contact', antispam: { honeypot: 'website', minFillMs: 0 },
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'topic', type: 'radio', label: 'Topic', default: 'b', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { name: 'news', type: 'checkbox', label: 'News', default: true },
  ],
}
const messages: StoredSubmission[] = []
let db: FormsDb, stop: () => Promise<void>
beforeAll(async () => {
  const started = await startD1()
  stop = started.stop
  db = createD1Client(started.binding as Parameters<typeof createD1Client>[0], { schema: formsSchema })
  await pushSchema(db)
}, 120_000)
afterAll(() => stop?.())

/** The page as the server renders it, for a browser that brings this cookie. */
async function page(cookie = '') {
  const back = readBack(new Request(`${SITE}/contact`, { headers: { cookie } }))
  return renderToStaticMarkup(<FormRenderer form={contact} submit={async () => { throw new Error('no JavaScript here') }} token={await formToken(contact, secret)} action="/api/forms" back={back} />)
}
/** Does what a browser does with this page: what is in its inputs goes to the address of the form. */
function send(html: string, typed: Record<string, string>) {
  const body = new URLSearchParams()
  for (const [, input = ''] of html.matchAll(/<input ([^>]*)>/g)) {
    const of = (attribute: string) => new RegExp(`(?:^| )${attribute}="([^"]*)"`).exec(input)?.[1]
    const name = of('name')!
    if (!/checkbox|radio/.test(of('type')!) || / checked/.test(input)) body.append(name, typed[name] ?? of('value') ?? '')
  }
  const address = new URL(/<form [^>]*action="([^"]*)"/.exec(html)![1]!, SITE)
  return handleForms(new Request(address, { method: 'POST', body, headers: { origin: SITE, referer: `${SITE}/contact` } }), {
    db, origin: SITE, actor: () => null, forms: [contact], secret, thanks: '/thanks',
    visitorLimit: limitVisitors({ limit: async () => ({ success: true }) }, () => '192.0.2.1'), onMessage: (message) => { messages.push(message) },
  })
}

it('is sent by the browser, comes back with what was wrong, and is saved once', async () => {
  const first = await send(await page(), { email: 'nobody' })
  expect([first.status, first.headers.get('location')]).toEqual([303, '/contact'])

  const again = await page(first.headers.getSetCookie()[0]!.split(';')[0])
  expect(again).toMatch(/<input [^>]*name="email"[^>]*value="nobody"|<input [^>]*value="nobody"[^>]*name="email"/)
  expect(again).toContain('email must be a valid email')
  expect(again).toContain('Please check one field.')
  for (let time = 1; time <= 2; time++) expect((await send(again, { email: 'ann@example.com' })).headers.get('location')).toBe('/thanks')
  expect(messages).toMatchObject([{ spam: false, data: { email: 'ann@example.com', topic: 'b', news: true } }])
})
