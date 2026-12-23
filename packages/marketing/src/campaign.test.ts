// A campaign through the real mail adapters, against providers that behave as their documentation says.
import { createMail, type MailAdapter } from '@openprim/mail'
import { makeBrevoAdapter } from '@openprim/mail/brevo'
import { makeResendAdapter } from '@openprim/mail/resend'
import { describe, expect, it } from 'vitest'
import { createMemoryComplianceStore, executeCompliantSend, type CampaignLegalContext, type CompliantRecipientMessage } from './compliance.js'
import { makeSelfManagedAdapter, type SelfManagedStore } from './self-managed.js'

const people = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `${name}@example.com`)
const legal: CampaignLegalContext = {
  region: 'US',
  oneClickUnsubscribeUrl: 'https://example.com/u',
  legal: { spf: true, dkim: true, dmarc: true, physicalPostalAddress: '1 Example Street', advertisingLabel: 'Advertisement' },
}
const campaign = { id: 'spring', name: 'Spring', subject: 'Spring', html: '<p>Hello</p>', listIds: ['news'] }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

type Name = 'brevo' | 'resend'
/** Takes an email per key. Asked again, Brevo refuses with `duplicate_parameter` for 30 minutes, and Resend answers as before for 24 hours. */
function provider(name: Name, { lostAt, answer }: { lostAt?: number; answer?: (to: string) => Response | undefined } = {}) {
  const got: string[] = [], keys = new Map<string, string>()
  let requests = 0
  const fetchImpl = (async (_url, init) => {
    requests += 1
    const body = JSON.parse(String(init!.body)) as { to: (string | { email: string })[]; headers: Record<string, string> }
    const to = typeof body.to[0] === 'string' ? body.to[0] : body.to[0]!.email
    const key = name === 'brevo' ? body.headers.idempotencyKey! : new Headers(init!.headers).get('idempotency-key')!
    if (keys.has(key)) return name === 'brevo' ? json({ code: 'duplicate_parameter', message: 'words' }, 400) : json({ id: keys.get(key) })
    const refusal = answer?.(to)
    if (refusal) return refusal
    got.push(to)
    keys.set(key, `id-${got.length}`)
    if (got.length === lostAt) throw new TypeError('connection lost')
    return json({ id: `id-${got.length}`, messageId: `id-${got.length}` }, 201)
  }) as typeof fetch
  const adapter: MailAdapter = name === 'brevo' ? makeBrevoAdapter({ apiKey: 'key', fetchImpl }) : makeResendAdapter({ apiKey: 'key', fetchImpl })
  return { adapter, got, requests: () => requests, forget: () => { keys.clear() }, emails: () => people.map((person) => got.filter((to) => to === person).length).join('') }
}
const retry = async <T>(attempt: () => Promise<T>): Promise<T> => {
  for (let tries = 1; ; tries++) {
    try { return await attempt() } catch (error) { if (!(error as { retryable?: boolean }).retryable || tries === 3) throw error }
  }
}
function campaignFor(adapter: MailAdapter, { withRetry = false, recipients = people } = {}) {
  const store = { getCampaign: async () => campaign, getListRecipients: async () => recipients } as unknown as SelfManagedStore
  for (const name of ['createSegment', 'listSegments', 'scheduleCampaign', 'recordOpen', 'recordClick'] as const) store[name] = (async () => undefined) as never
  const marketing = makeSelfManagedAdapter({ from: 'news@example.com', mail: createMail(adapter, withRetry ? { retry } : undefined), store, complianceStore: createMemoryComplianceStore() })
  return () => marketing.sendCampaign('spring', { legal, trackingBaseUrl: 'https://example.com/t' })
}
const outcome = (run: Promise<{ sent: string[]; refused: unknown[]; unconfirmed?: string[] }>) => run.then(
  ({ sent, refused, unconfirmed = [] }) => `sent ${sent.length}, unconfirmed ${unconfirmed.map((email) => email[0]).join('')}, refused ${refused.length}`,
  (error: Error) => `throws ${error.message}`)

describe('the connection is lost after the provider took the third email', () => {
  it.each([
    // provider, retry, first call, second call soon after, a call when the provider has forgotten the keys, and the emails per person after each
    ['brevo', true, 'sent 5, unconfirmed c, refused 0', '111111', 'sent 0, unconfirmed abcdef, refused 0', '111111', 'sent 6, unconfirmed , refused 0', '222222'],
    ['brevo', false, 'throws brevo request failed', '111000', 'sent 3, unconfirmed abc, refused 0', '111111', 'sent 6, unconfirmed , refused 0', '222222'],
    ['resend', true, 'sent 6, unconfirmed , refused 0', '111111', 'sent 6, unconfirmed , refused 0', '111111', 'sent 6, unconfirmed , refused 0', '222222'],
    ['resend', false, 'throws resend request unavailable', '111000', 'sent 6, unconfirmed , refused 0', '111111', 'sent 6, unconfirmed , refused 0', '222222'],
  ] as const)('%s, mail with retry: %s', async (name, withRetry, first, emailsFirst, second, emailsSecond, later, emailsLater) => {
    const { adapter, emails, forget } = provider(name, { lostAt: 3 })
    const send = campaignFor(adapter, { withRetry })
    expect([await outcome(send()), emails()]).toEqual([first, emailsFirst])
    expect([await outcome(send()), emails()]).toEqual([second, emailsSecond])
    forget()
    expect([await outcome(send()), emails()]).toEqual([later, emailsLater])
  })
})

describe('one address that is refused', () => {
  it.each(['brevo', 'resend'] as const)('by %s stops nobody after it', async (name) => {
    const { adapter, emails } = provider(name, { answer: (to) => (to === 'b@example.com' ? json({ message: 'b@example.com is blocked' }, name === 'brevo' ? 400 : 422) : undefined) })
    const result = await campaignFor(adapter)()
    expect(emails()).toBe('101111')
    expect(result.sent).toHaveLength(5)
    expect(result.refused).toEqual([{ email: 'b@example.com', code: 'not-accepted', reason: name === 'brevo' ? 'brevo request failed (400)' : 'resend request failed' }])
  })

  it('by mail itself doesn\'t either', async () => {
    const { adapter, got } = provider('brevo')
    const result = await campaignFor(adapter, { recipients: ['no address', 'a@example.com'] })()
    expect(got).toEqual(['a@example.com'])
    expect(result.refused).toEqual([{ email: 'no address', code: 'not-accepted', reason: 'invalid address in to' }])
  })

  it('after others is no reason to throw, and on its own it is', async () => {
    const answer = () => json({ message: 'blocked' }, 400)
    await expect(campaignFor(provider('brevo', { answer }).adapter, { recipients: ['a@example.com'] })()).rejects.toMatchObject({ name: 'MailProviderError', status: 400 })
  })
})

describe('what is wrong for everybody still stops the campaign', () => {
  it.each([401, 402, 403, 429, 503])('status %s, at the first email', async (status) => {
    const { adapter, requests } = provider('brevo', { answer: () => json({}, status) })
    await expect(campaignFor(adapter)()).rejects.toMatchObject({ name: 'MailProviderError', status })
    expect(requests()).toBe(1)
  })

  it('and so does a provider that has refused the first 100', async () => {
    const { adapter, requests } = provider('brevo', { answer: () => json({ message: 'sender is not valid' }, 400) })
    await expect(campaignFor(adapter, { recipients: Array.from({ length: 500 }, (_, n) => `p${n}@example.com`) })()).rejects.toMatchObject({ status: 400 })
    expect(requests()).toBe(100)
  })

  it('and an error that is not from mail', async () => {
    const run = executeCompliantSend(createMemoryComplianceStore(), { campaignId: 'spring', campaign, legal, recipients: people, trackingBaseUrl: 'https://example.com/t' },
      async () => { throw new Error('out of disk') })
    await expect(run).rejects.toThrow('out of disk')
  })
})

describe('the unsubscribe link', () => {
  const linksFor = async (oneClickUnsubscribeUrl: CampaignLegalContext['oneClickUnsubscribeUrl'], store = createMemoryComplianceStore()) => {
    const messages: CompliantRecipientMessage[] = []
    const run = executeCompliantSend(store, { campaignId: 'spring', campaign, legal: { ...legal, oneClickUnsubscribeUrl }, recipients: people, trackingBaseUrl: 'https://example.com/t' },
      async (message) => { messages.push(message) })
    const error = await run.then(() => undefined, (reason: unknown) => reason)
    return { error, links: messages.map(({ headers }) => headers['List-Unsubscribe']) }
  }

  it('is plain ASCII, whatever letters it had', async () => {
    const { links } = await linksFor('https://example.com/הסרה?שם=עדה')
    expect(links[0]).toBe('<https://example.com/%D7%94%D7%A1%D7%A8%D7%94?%D7%A9%D7%9D=%D7%A2%D7%93%D7%94>')
    expect((await linksFor(' https://example.com/u?t=a%2Fb ')).links[0]).toBe('<https://example.com/u?t=a%2Fb>')
  })

  it('has 978 characters at most, and one that is longer or no link stops the campaign before the first email', async () => {
    const long = (length: number) => 'https://example.com/u?t='.padEnd(length, 'x')
    expect((await linksFor(long(978))).links).toHaveLength(6)
    expect(await linksFor(long(979))).toMatchObject({ error: { name: 'ComplianceError', code: 'unsubscribe-url-too-long' }, links: [] })
    expect(await linksFor((email) => long(email.startsWith('f') ? 979 : 100))).toMatchObject({ error: { code: 'unsubscribe-url-too-long' }, links: [] })
    expect(await linksFor((email) => (email.startsWith('f') ? 'unsubscribe' : long(100)))).toMatchObject({ error: { code: 'invalid-unsubscribe-url' }, links: [] })
  })

  it('is made before the first email, and somebody who unsubscribes after that still gets none', async () => {
    const store = createMemoryComplianceStore()
    const got: string[] = []
    const { sent, refused } = await executeCompliantSend(store,
      { campaignId: 'spring', campaign, legal: { ...legal, oneClickUnsubscribeUrl: (email) => `https://example.com/u/${email}` }, recipients: people, trackingBaseUrl: 'https://example.com/t' },
      async ({ email }) => {
        got.push(email)
        if (email === 'a@example.com') await store.addSuppression({ email: 'd@example.com', reason: 'unsubscribe', suppressedAt: '2026-12-24T00:00:00Z' })
      })
    expect(got).toEqual(['a@example.com', 'b@example.com', 'c@example.com', 'e@example.com', 'f@example.com'])
    expect(sent).toEqual(got)
    expect(refused).toEqual([expect.objectContaining({ email: 'd@example.com', code: 'suppressed' })])
  })
})
