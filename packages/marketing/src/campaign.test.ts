// A campaign through the real mail adapters, against providers that behave as their documentation says.
import { createMail, MailProviderError, type MailAdapter } from '@openprim/mail'
import { makeBrevoAdapter } from '@openprim/mail/brevo'
import { makeResendAdapter } from '@openprim/mail/resend'
import { makeSendGridAdapter } from '@openprim/mail/sendgrid'
import { describe, expect, it } from 'vitest'
import { makeBrevoAdapter as makeBrevoCampaigns } from './brevo.js'
import { CampaignStoppedError, createMemoryComplianceStore, executeCompliantSend, type CampaignLegalContext, type CompliantRecipientMessage } from './compliance.js'
import type { SendCampaignOpts } from './index.js'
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
function campaignFor(adapter: MailAdapter, { withRetry = false, recipients = people, id = 'spring', change = {} } = {}) {
  const store = { getCampaign: async () => ({ ...campaign, ...change }), getListRecipients: async () => recipients } as unknown as SelfManagedStore
  for (const name of ['createSegment', 'listSegments', 'scheduleCampaign', 'recordOpen', 'recordClick'] as const) store[name] = (async () => undefined) as never
  const marketing = makeSelfManagedAdapter({ from: 'news@example.com', mail: createMail(adapter, withRetry ? { retry } : undefined), store, complianceStore: createMemoryComplianceStore() })
  return (opts: Partial<SendCampaignOpts> = {}) => marketing.sendCampaign(id, { legal, trackingBaseUrl: 'https://example.com/t', ...opts })
}
const outcome = (run: Promise<{ sent: string[]; refused: unknown[]; unconfirmed?: string[] }>) => run.then(
  ({ sent, refused, unconfirmed = [] }) => `sent ${sent.length}, unconfirmed ${unconfirmed.map((email) => email[0]).join('')}, refused ${refused.length}`,
  (error: Error) => `throws ${error.message}`)

describe('the connection is lost after the provider took the third email', () => {
  it.each([
    // provider, retry, first call, second call soon after, a call when the provider has forgotten the keys, and the emails per person after each
    ['brevo', true, 'sent 5, unconfirmed c, refused 0', '111111', 'sent 0, unconfirmed abcdef, refused 0', '111111', 'sent 6, unconfirmed , refused 0', '222222'],
    ['brevo', false, 'throws campaign stopped: 2 sent, 1 unconfirmed, 3 remaining', '111000', 'sent 3, unconfirmed abc, refused 0', '111111', 'sent 6, unconfirmed , refused 0', '222222'],
    ['resend', true, 'sent 6, unconfirmed , refused 0', '111111', 'sent 6, unconfirmed , refused 0', '111111', 'sent 6, unconfirmed , refused 0', '222222'],
    ['resend', false, 'throws campaign stopped: 2 sent, 1 unconfirmed, 3 remaining', '111000', 'sent 6, unconfirmed , refused 0', '111111', 'sent 6, unconfirmed , refused 0', '222222'],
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

describe('one email per person', () => {
  it('who is on the lists twice', async () => {
    const { adapter, got } = provider('brevo')
    const result = await campaignFor(adapter, { recipients: ['a@example.com', 'b@example.com', ' A@example.com'] })()
    expect(got).toEqual(['a@example.com', 'b@example.com'])
    expect(result).toEqual({ sent: got, unconfirmed: [], refused: [] })
  })

  it('and one refusal, also when everybody has a link of their own', async () => {
    const complianceStore = createMemoryComplianceStore({ suppressed: [{ email: 'a@example.com', reason: 'unsubscribe', suppressedAt: '2026-12-24T00:00:00Z' }] })
    const own = { ...legal, oneClickUnsubscribeUrl: (email: string) => `https://example.com/u/${email}` }
    const { sent, refused } = await executeCompliantSend(complianceStore,
      { campaignId: 'spring', campaign, legal: own, recipients: ['a@example.com', 'A@example.com', 'b@example.com'], trackingBaseUrl: 'https://example.com/t' }, async () => undefined)
    expect(sent).toEqual(['b@example.com'])
    expect(refused).toEqual([expect.objectContaining({ email: 'a@example.com', code: 'suppressed' })])
  })

  it('for each campaign, also when two with other texts have the same name', async () => {
    const { adapter, emails } = provider('resend')
    await campaignFor(adapter)()
    await campaignFor(adapter)()
    expect(emails()).toBe('111111')
    for (const change of [{ subject: 'Spring again' }, { html: '<p>Hello again</p>' }, { text: 'Hello again' }]) await campaignFor(adapter, { change })()
    expect(emails()).toBe('444444')
  })

  it('is unconfirmed when Resend has had the key with another link, and the campaign goes on', async () => {
    const { adapter, got } = provider('resend', { answer: (to) => (to === 'b@example.com' ? json({ name: 'invalid_idempotent_request' }, 409) : undefined) })
    expect(await campaignFor(adapter)()).toEqual({ sent: people.filter((email) => email !== 'b@example.com'), unconfirmed: ['b@example.com'], refused: [] })
    expect(got).toHaveLength(5)
  })

  it('is what a campaign with a long Hebrew name gives too', async () => {
    const { adapter, emails } = provider('resend')
    const send = campaignFor(adapter, { id: 'camp_' + 'מבצע-אביב-'.repeat(6) })
    expect((await send()).sent).toEqual(people)
    expect((await send()).sent).toEqual(people)
    expect(emails()).toBe('111111')
  })
})

describe('addresses that are none', () => {
  const wrong = Array.from({ length: 120 }, (_, n) => `no address ${n}`)
  it('stop nobody, however many come first', async () => {
    const { adapter, got } = provider('resend')
    const { sent, refused } = await campaignFor(adapter, { recipients: [...wrong, 'a@example.com'] })()
    expect(sent).toEqual(['a@example.com'])
    expect(got).toEqual(sent)
    expect(refused).toHaveLength(120)
  })

  it('are listed when there is nobody else', async () => {
    const { adapter, requests } = provider('resend')
    expect(await campaignFor(adapter, { recipients: wrong.slice(0, 1) })()).toMatchObject({ sent: [], refused: [{ email: 'no address 0', code: 'not-accepted' }] })
    expect(requests()).toBe(0)
  })
})

describe('what is wrong for everybody still stops the campaign', () => {
  it.each([401, 402, 403, 429])('status %s, at the first email', async (status) => {
    const { adapter, requests } = provider('brevo', { answer: () => json({}, status) })
    await expect(campaignFor(adapter)()).rejects.toMatchObject({ name: 'MailProviderError', status })
    expect(requests()).toBe(1)
  })

  it('and so does a provider that has refused the first 100', async () => {
    const { adapter, requests } = provider('brevo', { answer: () => json({ message: 'sender is not valid' }, 400) })
    await expect(campaignFor(adapter, { recipients: Array.from({ length: 500 }, (_, n) => `p${n}@example.com`) })()).rejects.toMatchObject({ status: 400 })
    expect(requests()).toBe(100)
  })

  const crowd = (count: number) => Array.from({ length: count }, (_, n) => `p${n}@example.com`)
  it('and so do 100 refusals in a row after somebody has the email', async () => {
    const { adapter, requests } = provider('brevo', { answer: (to) => (to === 'p0@example.com' ? undefined : json({ message: 'words' }, 400)) })
    const error: unknown = await campaignFor(adapter, { recipients: crowd(150) })().catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(CampaignStoppedError)
    const { result, cause } = error as CampaignStoppedError
    expect(requests()).toBe(101)
    expect(cause).toMatchObject({ status: 400 })
    expect(result.sent).toEqual(['p0@example.com'])
    expect(result.refused.map(({ email }) => email)).toEqual(crowd(101).slice(1))
    expect(result.remaining).toEqual(crowd(150).slice(101))
  })

  it('but not 198 with an email between them, or 100 at the very end', async () => {
    const between = provider('brevo', { answer: (to) => (to === 'p99@example.com' ? undefined : json({}, 400)) })
    expect(await outcome(campaignFor(between.adapter, { recipients: ['a@example.com', ...crowd(199).filter((email) => email !== 'p0@example.com')] })())).toBe('sent 1, unconfirmed , refused 198')
    const last = provider('brevo', { answer: (to) => (to === 'p0@example.com' ? undefined : json({}, 400)) })
    expect(await outcome(campaignFor(last.adapter, { recipients: crowd(101) })())).toBe('sent 1, unconfirmed , refused 100')
  })

  it.each([
    ['Amazon SES', 400, Object.assign(new Error('words'), { name: 'SendingPausedException' })],
    ['Postmark', 422, Object.assign(new Error('words'), { code: 413, statusCode: 422 })],
    ['Brevo', 400, { code: 'account_under_validation', message: 'words' }],
  ])('and an account that %s stops halfway, where nobody after that counts as refused', async (name, status, cause) => {
    const input = { campaignId: 'spring', campaign, legal, recipients: people, trackingBaseUrl: 'https://example.com/t' }
    const run = executeCompliantSend(createMemoryComplianceStore(), input, async ({ email }) => {
      if (email === 'c@example.com') throw new MailProviderError('no', name, false, cause, status)
    })
    await expect(run).rejects.toMatchObject({ name: 'CampaignStoppedError', result: { sent: people.slice(0, 2), refused: [], unconfirmed: [], remaining: people.slice(2) } })
  })

  it('and an error that is not from mail', async () => {
    const reason = new Error('out of disk')
    const run = executeCompliantSend(createMemoryComplianceStore(), { campaignId: 'spring', campaign, legal, recipients: people, trackingBaseUrl: 'https://example.com/t' },
      async () => { throw reason })
    await expect(run).rejects.toMatchObject({ name: 'CampaignStoppedError', cause: reason, result: { unconfirmed: ['a@example.com'] } })
  })
})

describe('a campaign that stops halfway', () => {
  const [a, b, c, d, e, f] = people as [string, string, string, string, string, string]
  /** SendGrid has no key against sending twice. It answers the third email with `third`, or not at all. */
  function sendgrid(third: number | 'no answer') {
    const got: string[] = []
    let requests = 0
    const fetchImpl = (async (_url, init) => {
      requests += 1
      const to = (JSON.parse(String(init!.body)) as { personalizations: { to: { email: string }[] }[] }).personalizations[0]!.to[0]!.email
      if (requests === 3 && typeof third === 'number') return json({ errors: [{ message: 'words' }] }, third)
      got.push(to)
      if (requests === 3) throw new TypeError('connection lost')
      return new Response(null, { status: 202, headers: { 'x-message-id': String(requests) } })
    }) as typeof fetch
    return { send: campaignFor(makeSendGridAdapter({ apiKey: 'key', fetchImpl })), emails: () => people.map((person) => got.filter((to) => to === person).length).join('') }
  }
  const stopped = async (run: Promise<unknown>) => {
    const error: unknown = await run.then(() => undefined, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(CampaignStoppedError)
    return error as CampaignStoppedError
  }

  it('says who has the email, and goes on with the others, so that nobody gets it twice', async () => {
    const { send, emails } = sendgrid('no answer')
    const error = await stopped(send())
    expect(error).toMatchObject({ message: 'campaign stopped: 2 sent, 1 unconfirmed, 3 remaining', cause: { name: 'MailProviderError', provider: 'sendgrid', retryable: true } })
    expect(error.result).toEqual({ sent: [a, b], unconfirmed: [c], refused: [], remaining: [d, e, f] })
    expect(emails()).toBe('111000')
    expect(await send({ only: error.result.remaining })).toEqual({ sent: [d, e, f], unconfirmed: [], refused: [] })
    expect(emails()).toBe('111111')
  })

  it.each([401, 402, 403, 429])('an answer with status %s means that this person does not have it', async (status) => {
    const { send, emails } = sendgrid(status)
    const error = await stopped(send())
    expect(error.result).toEqual({ sent: [a, b], unconfirmed: [], refused: [], remaining: [c, d, e, f] })
    expect(error.cause).toMatchObject({ status })
    await send({ only: error.result.remaining })
    expect(emails()).toBe('111111')
  })

  it.each([500, 503])('an answer with status %s does not say', async (status) => {
    const { result } = await stopped(sendgrid(status).send())
    expect(result).toEqual({ sent: [a, b], unconfirmed: [c], refused: [], remaining: [d, e, f] })
  })

  it('an email that could not be sent at all leaves its person with the remaining', async () => {
    const input = { campaignId: 'spring', campaign, legal, recipients: people, trackingBaseUrl: 'https://example.com/t' }
    for (const reason of [
      Object.assign(new Error('resend request failed'), { name: 'MailProviderError', retryable: false, cause: { code: 'invalid_request' } }),
      Object.assign(new Error('invalid API key'), { name: 'MailValidationError', field: 'apiKey' }),
    ]) {
      const from = (first: string) => executeCompliantSend(createMemoryComplianceStore(), input, async ({ email }) => { if (email === first) throw reason })
      expect((await stopped(from(c))).result).toEqual({ sent: [a, b], unconfirmed: [], refused: [], remaining: [c, d, e, f] })
      await expect(from(a)).rejects.toBe(reason)
    }
  })

  it('before the provider was asked, the person at whom it stopped is one of the remaining', async () => {
    const store = createMemoryComplianceStore()
    const isSuppressed = store.isSuppressed.bind(store)
    store.isSuppressed = async (email) => { if (email === c) throw new Error('database is gone'); return isSuppressed(email) }
    const input = { campaignId: 'spring', campaign, legal, recipients: people, trackingBaseUrl: 'https://example.com/t' }
    const { result, cause } = await stopped(executeCompliantSend(store, input, async () => undefined))
    expect(result).toEqual({ sent: [a, b], unconfirmed: [], refused: [], remaining: [c, d, e, f] })
    expect(cause).toMatchObject({ message: 'database is gone' })
  })

  it('leaves out of the remaining who is in the list twice and has the email', async () => {
    const input = { campaignId: 'spring', campaign, legal, recipients: [a, b, 'A@example.com ', c, c], trackingBaseUrl: 'https://example.com/t' }
    const { result } = await stopped(executeCompliantSend(createMemoryComplianceStore(), input, async ({ email }) => {
      if (email === b) throw Object.assign(new Error('slow down'), { name: 'MailProviderError', retryable: true, status: 429 })
    }))
    expect(result).toMatchObject({ sent: [a], remaining: [b, c] })
  })

  it('and another error than this one means that nobody has it', async () => {
    const { adapter, got } = provider('brevo', { answer: () => json({}, 401) })
    const error: unknown = await campaignFor(adapter)().catch((reason: unknown) => reason)
    expect(error).not.toBeInstanceOf(CampaignStoppedError)
    expect(got).toEqual([])
  })
})

describe('only some of the people', () => {
  it('are the ones who are still on the lists', async () => {
    const { adapter, got } = provider('resend')
    expect(await campaignFor(adapter)({ only: ['B@example.com', 'gone@example.com'] })).toMatchObject({ sent: ['b@example.com'] })
    expect(await campaignFor(adapter)({ only: [] })).toMatchObject({ sent: [] })
    expect(got).toEqual(['b@example.com'])
  })

  it('is refused by Brevo\'s own campaigns, which go to whole lists, and an error before the campaign is as it was', async () => {
    const requests: string[] = []
    const fetchImpl = (async (url, init) => {
      requests.push(`${init!.method} ${new URL(String(url)).pathname}`)
      return String(url).includes('/contacts') ? json({ name: 'News', contacts: people.map((email, id) => ({ id, email })), count: people.length }) : json({ recipients: { lists: [1] } })
    }) as typeof fetch
    const complianceStore = createMemoryComplianceStore()
    const brevo = makeBrevoCampaigns({ apiKey: 'key', fetchImpl, senderEmail: 'news@example.com', complianceStore })
    const opts = { legal, trackingBaseUrl: 'https://example.com/t' }
    await expect(brevo.sendCampaign('7', { ...opts, only: [people[0]!] })).rejects.toMatchObject({ name: 'MarketingProviderError', message: 'brevo sends a campaign to whole lists', retryable: false })
    expect(requests).toEqual([])

    complianceStore.getConsent = async (email) => { if (email === 'c@example.com') throw new Error('database is gone'); return null }
    await expect(brevo.sendCampaign('7', opts)).rejects.toThrow('database is gone')
    expect(requests.some((request) => request.endsWith('/sendNow'))).toBe(false)
  })

  it.each([['the campaign', '/v3/emailCampaigns/7'], ['a list', '/v3/contacts/lists/1/contacts']])('at Brevo, not being able to read %s is an error and not a campaign without people', async (_, broken) => {
    const requests: string[] = []
    const fetchImpl = (async (url) => {
      const { pathname } = new URL(String(url))
      requests.push(pathname)
      if (pathname !== broken) return json({ name: 'News', recipients: { lists: [1] } })
      return new Response(JSON.stringify({ message: 'slow down' }), { status: 429, headers: { 'x-sib-ratelimit-reset': '3600' } })
    }) as typeof fetch
    const brevo = makeBrevoCampaigns({ apiKey: 'key', fetchImpl, senderEmail: 'news@example.com', complianceStore: createMemoryComplianceStore() })
    await expect(brevo.sendCampaign('7', { legal, trackingBaseUrl: 'https://example.com/t' })).rejects.toMatchObject({ name: 'MarketingProviderError', retryable: true, retryAfterMs: 3_600_000, cause: { status: 429 } })
    expect(requests.at(-1)).toBe(broken)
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

  it('can come from a function that takes its time, such as one that signs it', async () => {
    const { links } = await linksFor(async (email) => `https://example.com/u?t=signed-${email[0]}`)
    expect(links).toEqual(people.map((email) => `<https://example.com/u?t=signed-${email[0]}>`))
    const broken = new Error('no secret')
    expect(await linksFor(async (email) => { if (email.startsWith('f')) throw broken; return 'https://example.com/u' })).toEqual({ error: broken, links: [] })
  })

  it.each(['http://example.com/u', 'mailto:stop@example.com>,<https://example.com', 'javascript:alert(1)'])('is HTTPS and nothing else: %s', async (link) => {
    expect(await linksFor(link)).toMatchObject({ error: { name: 'ComplianceError', code: 'invalid-unsubscribe-url' }, links: [] })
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
