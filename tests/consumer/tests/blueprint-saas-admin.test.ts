/**
 * A SaaS app, from the new account to the paid plan: sign-in → team → invitation → project → report → webhook, with a limit for every month. The
 * tests go through its addresses, as a browser, a customer's program and PayPal do.
 * The packages have tests of their own. This one is about how an app puts them together.
 */
import { auditLog } from '@openprim/audit'
import { entitlements } from '@openprim/entitlements'
import { ledgerEntries } from '@openprim/ledger'
import type { MailMessage } from '@openprim/mail'
import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/blueprints/saas-admin/wiring/app'
import type { Payments } from '../src/blueprints/saas-admin/wiring/billing'
import { createDb, reports, subscriptions, type Db } from '../src/blueprints/saas-admin/wiring/db'
import { savePlans } from '../src/blueprints/saas-admin/wiring/plans'

const ORIGIN = 'https://app.example'
const PRO_PLAN = 'P-PRO'
const PASSWORD = 'a long password'
const DAY = 24 * 60 * 60_000

type Paid = { eventId: string; subscriptionId: string; saleId: string; paidAt: string; refunded?: number }

/** PayPal, as far as this app needs it. Its messages are plain JSON here, and the package checks the real ones. */
function createFakePaypal() {
  const known = new Map<string, { id: string; planId: string; customId: string; state: string; approvalUrl?: string }>()
  const outside = async (): Promise<never> => { throw new Error('this app only sells subscriptions') }
  const find = (id: string) => {
    const subscription = known.get(id)
    if (!subscription) throw new Error(`PayPal does not know ${id}`)
    return subscription
  }
  const payments: Payments = {
    provider: 'paypal', emitsInvoiceOnCharge: false, charge: outside, refund: outside, reconcileRefund: outside,
    async createSubscription({ planId, customId }) {
      const id = `I-TEST${known.size + 1}`
      known.set(id, { id, planId, customId, state: 'APPROVAL_PENDING', approvalUrl: `https://paypal.example/${id}` })
      return { ...find(id) }
    },
    getSubscription: async (id) => ({ ...find(id) }),
    async cancelSubscription({ subscriptionId }) { find(subscriptionId).state = 'CANCELLED' },
    async parseWebhook(raw) {
      const { eventId, subscriptionId, saleId, paidAt, refunded } = JSON.parse(raw) as Paid
      if (refunded !== undefined) {
        return {
          kind: 'refund', eventId, subscriptionId, chargeKey: saleId, providerChargeId: saleId, refundKey: `refund:${saleId}:${eventId}`, providerRef: eventId,
          amount: BigInt(refunded), currency: 'EUR',
        }
      }
      return { kind: 'settlement', eventId, subscriptionId, chargeKey: saleId, providerRef: saleId, amount: 1_900n, currency: 'EUR', paidAt }
    },
  }
  return { payments, agree: (id: string, state = 'ACTIVE') => { Object.assign(find(id), { state, approvalUrl: undefined }) } }
}

describe('blueprint: saas-admin — sign-in → teams → plan → limits → API keys and webhooks', () => {
  let db: Db
  let app: ReturnType<typeof createApp>
  let paypal: ReturnType<typeof createFakePaypal>
  let mails: MailMessage[]
  let calls: { url: string; headers: Headers; body: string }[]
  let work: Promise<void>[]

  beforeEach(async () => {
    db = await createDb()
    await savePlans(db)
    paypal = createFakePaypal()
    mails = []
    calls = []
    work = []
    app = createApp(db, {
      origin: ORIGIN,
      mail: { async send(message) { mails.push(message); return { id: String(mails.length), provider: 'test' } } },
      payments: paypal.payments,
      proPlanId: PRO_PLAN,
      webhooks: {
        secret: 'only for this test, with 32 characters or more',
        fetch: async (input, init) => {
          calls.push({ url: String(input), headers: new Headers(init?.headers), body: String(init?.body) })
          return new Response('ok')
        },
      },
      secrets: { jwt: 'only for this test', pepper: 'also only for this test' },
      background: (sending) => { work.push(sending) },
    })
  })
  afterEach(async () => { await db.$client.close() })

  /** The secret behind the link in the last email to somebody. */
  const linkTo = (email: string) => /#(?:token|secret)=(\S+)/.exec(mails.findLast(({ to }) => to === email)?.text ?? '')?.[1]

  /** A browser. It keeps the cookies, and says where a request comes from. */
  function openBrowser() {
    const cookies = new Map<string, string>()
    async function send(path: string, method: string, body?: unknown) {
      const response = await app.fetch(new Request(`${ORIGIN}${path}`, {
        method,
        headers: { origin: ORIGIN, cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '), 'cf-connecting-ip': '203.0.113.7' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }))
      for (const line of response.headers.getSetCookie()) {
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? []
        if (/; Max-Age=0(?:;|$)/.test(line)) cookies.delete(name)
        else cookies.set(name, value)
      }
      const answer = await response.text()
      return { status: response.status, answer: (answer ? JSON.parse(answer) : null) as Record<string, any> | null }
    }
    const address = (call: string, team?: string) => `/api/app?call=${call}${team ? `&team=${team}` : ''}`
    return {
      account: (body: object) => send('/api/auth', 'POST', body),
      read: (call: string, team?: string, input: object = {}) => send(`${address(call, team)}&input=${encodeURIComponent(JSON.stringify(input))}`, 'GET'),
      write: (call: string, team?: string, input: object = {}) => send(address(call, team), 'POST', input),
    }
  }
  type Browser = ReturnType<typeof openBrowser>

  async function signUp(email: string): Promise<Browser> {
    const page = openBrowser()
    expect((await page.account({ action: 'sign-up', email })).status).toBe(202)
    await Promise.all(work)
    expect((await page.account({ action: 'reset-password', token: linkTo(email), password: PASSWORD })).status).toBe(204)
    expect((await page.account({ action: 'sign-in', email, password: PASSWORD })).status).toBe(200)
    return page
  }

  /** Somebody with a team of their own and a project in it. */
  async function start(name: string) {
    const page = await signUp(`${name}@example.com`)
    const team: string = (await page.write('createTeam', undefined, { name, slug: name })).answer?.createTeam.id
    const projectId: string = (await page.write('createProject', team, { name: `Website of ${name}` })).answer?.createProject.id
    const makeReport = (id: string = crypto.randomUUID()) => page.write('makeReport', team, { projectId, id })
    return { page, team, projectId, makeReport }
  }

  const tellPaypal = (paid: Paid) => app.fetch(new Request(`${ORIGIN}/api/paypal`, { method: 'POST', body: JSON.stringify(paid) }))

  async function subscribe({ page, team }: { page: Browser; team: string }, paidAt = new Date()) {
    const { answer } = await page.write('subscribe', team)
    const subscriptionId = String(answer?.subscribe.approvalUrl).split('/').at(-1)!
    paypal.agree(subscriptionId)
    const payment = { eventId: `event-${subscriptionId}`, subscriptionId, saleId: `sale-${subscriptionId}`, paidAt: paidAt.toISOString() }
    expect((await tellPaypal(payment)).status).toBe(200)
    return payment
  }

  const callApi = (key: string, body: object) => app.fetch(new Request(`${ORIGIN}/api/v1/reports`, {
    method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body),
  }))

  it('takes somebody from a new account to the first report', async () => {
    const { page, team, makeReport } = await start('acme')
    expect((await page.read('myTeams')).answer).toEqual({ myTeams: [{ id: team, name: 'acme', slug: 'acme', role: 'owner' }] })

    const id = crypto.randomUUID()
    // The answer got lost, and the browser asks again.
    for (let i = 0; i < 2; i++) expect(await makeReport(id)).toEqual({ status: 200, answer: { makeReport: { id } } })
    expect((await page.read('report', team, { id })).answer?.report.content).toBeNull()
    await app.timer()
    expect((await page.read('report', team, { id })).answer?.report.content).toContain('Website of acme')

    expect((await page.read('plan', team)).answer).toEqual({ plan: { plan: 'free', reports: { used: 1, left: 2 } } })
    const { answer } = await page.read('log', team)
    expect(answer?.log.items.map(({ action }: { action: string }) => action).sort()).toEqual(['project.created', 'report.requested'])
  })

  it('invites somebody, who is in with the link and may do what the role says', async () => {
    const { page, team } = await start('acme')
    const email = 'bob@example.com'
    expect((await page.write('invite', team, { email, role: 'member' })).status).toBe(200)
    expect((await page.read('members', team)).answer?.members).toMatchObject([{ role: 'owner', status: 'active' }, { email, role: 'member', status: 'pending_approval' }])
    await app.timer()

    const bob = openBrowser()
    const secret = linkTo(email)
    expect((await bob.write('join', undefined, { team, secret })).status).toBe(200)
    expect((await bob.read('projects', team)).answer?.projects).toHaveLength(1)
    // The link works once.
    expect(await openBrowser().write('join', undefined, { team, secret })).toMatchObject({ status: 400, answer: { error: { code: 'LINK_OVER' } } })

    for (const [call, input] of [
      ['invite', { email: 'eve@example.com', role: 'member' }], ['issueKey', {}], ['subscribe', {}],
      ['addWebhook', { name: 'x', url: 'https://hooks.example.com', events: ['report.ready'] }],
    ] as const) expect(await bob.write(call, team, input)).toMatchObject({ status: 403, answer: { error: { code: 'PERMISSION_DENIED' } } })

    const bobId = (await page.read('members', team)).answer?.members.find((each: { email: string }) => each.email === email).userId
    expect((await page.write('removeMember', team, { userId: bobId })).status).toBe(200)
    expect((await bob.read('projects', team)).status).toBe(403)
    expect((await page.read('log', team)).answer?.log.items.map(({ action }: { action: string }) => action)).toEqual(expect.arrayContaining(['member.invited', 'member.joined', 'member.removed']))
  })

  it('lets somebody with a team of their own into another one, and signs nobody in with that link', async () => {
    const [acme, globex] = [await start('acme'), await start('globex')]
    await acme.page.write('invite', acme.team, { email: 'globex@example.com', role: 'admin' })
    await app.timer()
    const passedOn = openBrowser()
    expect((await passedOn.write('join', undefined, { team: acme.team, secret: linkTo('globex@example.com') })).answer).toEqual({ join: { signedIn: false } })
    expect((await passedOn.read('projects', globex.team)).status).toBe(401)
    expect((await globex.page.read('myTeams')).answer?.myTeams).toMatchObject([{ name: 'acme', role: 'admin' }, { name: 'globex', role: 'owner' }])
  })

  it('signs nobody in to an account with a password, also when it has no team yet', async () => {
    const { page, team } = await start('acme')
    await signUp('carol@example.com')
    await page.write('invite', team, { email: 'carol@example.com', role: 'member' })
    await app.timer()
    const passedOn = openBrowser()
    expect((await passedOn.write('join', undefined, { team, secret: linkTo('carol@example.com') })).answer).toEqual({ join: { signedIn: false } })
    expect((await passedOn.read('myTeams')).status).toBe(401)
  })

  it('keeps the owner in the team', async () => {
    const [acme, globex] = [await start('acme'), await start('globex')]
    await acme.page.write('invite', acme.team, { email: 'globex@example.com', role: 'admin' })
    await app.timer()
    await openBrowser().write('join', undefined, { team: acme.team, secret: linkTo('globex@example.com') })
    const { userId } = (await acme.page.read('members', acme.team)).answer?.members.find(({ role }: { role: string }) => role === 'owner')
    expect((await globex.page.write('removeMember', acme.team, { userId })).status).toBe(403)
    expect((await acme.page.write('removeMember', acme.team, { userId })).status).toBe(404)
    expect((await acme.page.read('projects', acme.team)).status).toBe(200)
  })

  it('never shows a team what belongs to another one', async () => {
    const [acme, globex] = [await start('acme'), await start('globex')]
    for (const each of [acme, globex]) await subscribe(each)
    const id = crypto.randomUUID()
    await acme.makeReport(id)
    const { id: hook } = (await acme.page.write('addWebhook', acme.team, { name: 'Acme', url: 'https://hooks.example.com/acme', events: ['report.ready'] })).answer?.addWebhook.webhook
    const { id: keyId } = (await acme.page.write('issueKey', acme.team)).answer?.issueKey
    const globexKey: string = (await globex.page.write('issueKey', globex.team)).answer?.issueKey.key

    // With the address of the other team, they may do nothing there.
    for (const call of ['projects', 'members', 'plan', 'keys', 'webhooks', 'log']) {
      expect([call, (await globex.page.read(call, acme.team)).status]).toEqual([call, 403])
    }
    expect((await globex.page.write('createProject', acme.team, { name: 'x' })).status).toBe(403)

    // And in their own team, the IDs of the other one lead nowhere.
    const missing = { status: 404 }
    expect(await globex.page.read('report', globex.team, { id })).toMatchObject(missing)
    expect(await globex.page.write('makeReport', globex.team, { projectId: acme.projectId, id: crypto.randomUUID() })).toMatchObject(missing)
    expect(await globex.page.write('revokeKey', globex.team, { id: keyId })).toMatchObject(missing)
    expect(await globex.page.write('removeWebhook', globex.team, { id: hook })).toMatchObject(missing)
    expect((await callApi(globexKey, { projectId: acme.projectId, id: crypto.randomUUID() })).status).toBe(404)
    expect((await globex.page.read('webhooks', globex.team)).answer).toEqual({ webhooks: [] })
    const { answer } = await globex.page.read('log', globex.team)
    expect(new Set(answer?.log.items.map(({ tenantId }: { tenantId: string }) => tenantId))).toEqual(new Set([globex.team]))

    expect((await acme.page.write('removeWebhook', acme.team, { id: hook })).status).toBe(200)
    expect((await acme.page.read('log', acme.team)).answer?.log.items.map(({ action }: { action: string }) => action))
      .toEqual(expect.arrayContaining(['webhook.added', 'webhook.removed', 'key.issued']))

    // Without signing in, there is nothing at all.
    expect((await openBrowser().read('projects', acme.team)).status).toBe(401)
  })

  it('refuses what is not part of the plan, before the first payment and after the last one', async () => {
    const acme = await start('acme')
    const hook = { name: 'Acme', url: 'https://hooks.example.com/acme', events: ['report.ready'] }
    const refused = { status: 402, answer: { error: { code: 'PLAN_REQUIRED' } } }
    expect(await acme.page.write('issueKey', acme.team)).toMatchObject(refused)
    expect(await acme.page.write('addWebhook', acme.team, hook)).toMatchObject(refused)

    await subscribe(acme)
    const key: string = (await acme.page.write('issueKey', acme.team)).answer?.issueKey.key
    expect((await acme.page.write('addWebhook', acme.team, hook)).status).toBe(200)
    const id = crypto.randomUUID()
    expect((await callApi(key, { projectId: acme.projectId, id })).status).toBe(202)
    await app.timer()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.headers.get('webhook-signature')).toMatch(/^v1,/)
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ type: 'report.ready', data: { reportId: id, projectId: acme.projectId } })

    await db.update(entitlements).set({ expiresAt: new Date(Date.now() - 1000) })
    expect((await callApi(key, { projectId: acme.projectId, id: crypto.randomUUID() })).status).toBe(402)
    expect((await callApi('wrong.key', {})).status).toBe(401)
    // What everybody has goes on.
    expect((await acme.makeReport()).status).toBe(200)
    await app.timer()
    expect(calls).toHaveLength(1)
  })

  it('holds the limit when two requests come at once, and a payment raises it', async () => {
    const acme = await start('acme')
    for (let i = 0; i < 2; i++) expect((await acme.makeReport()).status).toBe(200)
    // One is left.
    const both = await Promise.all([acme.makeReport(), acme.makeReport()])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 429])
    expect(both.find(({ status }) => status === 429)?.answer?.error.code).toBe('QUOTA_EXHAUSTED')
    expect(await db.select().from(reports)).toHaveLength(3)
    expect((await acme.page.read('plan', acme.team)).answer?.plan.reports).toEqual({ used: 3, left: 0 })

    await subscribe(acme)
    expect((await acme.makeReport()).status).toBe(200)
    expect((await acme.page.read('plan', acme.team)).answer?.plan).toEqual({ plan: 'pro', reports: { used: 4, left: 496 } })
  })

  it('changes the plan once for a payment, however often PayPal reports it', async () => {
    const acme = await start('acme')
    const paidAt = new Date()
    const payment = await subscribe(acme, paidAt)
    const plan = async () => ({
      until: (await db.select({ paidUntil: subscriptions.paidUntil }).from(subscriptions)).map(({ paidUntil }) => paidUntil?.toISOString()),
      ends: new Set((await db.select({ expiresAt: entitlements.expiresAt }).from(entitlements)).map(({ expiresAt }) => expiresAt?.toISOString())),
      booked: (await db.select({ delta: ledgerEntries.delta }).from(ledgerEntries)).map(({ delta }) => delta),
      logged: (await db.select().from(auditLog).where(sql`action = 'plan.paid'`)).length,
    })
    const first = await plan()
    expect(first).toMatchObject({ booked: [1_900n], logged: 1 })
    expect(first.ends).toEqual(new Set(first.until))
    expect(Date.parse(first.until[0]!) - paidAt.getTime()).toBeGreaterThan(30 * DAY)

    // The same message again, and another message about the same payment.
    for (const again of [payment, { ...payment, eventId: 'another-event' }]) expect((await tellPaypal(again)).status).toBe(200)
    expect(await plan()).toEqual(first)
    // An older payment that comes late is booked, and takes nothing from the plan.
    expect((await tellPaypal({ ...payment, eventId: 'late', saleId: 'sale-before', paidAt: new Date(paidAt.getTime() - 31 * DAY).toISOString() })).status).toBe(200)
    expect(await plan()).toEqual({ ...first, booked: [1_900n, 1_900n] })

    await app.timer()
    expect(mails.filter(({ subject }) => subject === 'Thank you for your payment').map(({ to }) => to)).toEqual(['acme@example.com'])

    expect(await acme.page.write('subscribe', acme.team)).toMatchObject({ status: 409, answer: { error: { code: 'ALREADY_SUBSCRIBED' } } })
    expect((await acme.page.write('cancelPlan', acme.team)).status).toBe(200)
    // They have paid for this month.
    expect((await acme.page.read('plan', acme.team)).answer?.plan.plan).toBe('pro')
  })

  it('ends the plan when the last payment is refunded, and not for a part of it or for an earlier one', async () => {
    const acme = await start('acme')
    const before = await subscribe(acme, new Date(Date.now() - 30 * DAY))
    const last = { ...before, eventId: 'second', saleId: 'sale-second', paidAt: new Date().toISOString() }
    expect((await tellPaypal(last)).status).toBe(200)
    const plan = async () => (await acme.page.read('plan', acme.team)).answer?.plan.plan

    for (const refund of [{ ...before, eventId: 'refund-1', refunded: 1_900 }, { ...last, eventId: 'refund-2', refunded: 500 }]) {
      expect((await tellPaypal(refund)).status).toBe(200)
      expect(await plan()).toBe('pro')
    }
    expect((await tellPaypal({ ...last, eventId: 'refund-3', refunded: 1_900 })).status).toBe(200)
    expect(await plan()).toBe('free')
    expect((await acme.page.write('issueKey', acme.team)).status).toBe(402)
  })

  it('cancels a subscription that PayPal has suspended, because it could go on later', async () => {
    const { page, team } = await start('acme')
    await page.write('subscribe', team)
    paypal.agree('I-TEST1', 'SUSPENDED')
    expect((await page.write('cancelPlan', team)).status).toBe(200)
    expect((await paypal.payments.getSubscription('I-TEST1')).state).toBe('CANCELLED')
  })

  it('gives nothing for a payment of another product', async () => {
    const { page, team } = await start('acme')
    expect((await tellPaypal({ eventId: 'other', subscriptionId: 'I-OTHER', saleId: 'sale-other', paidAt: new Date().toISOString() })).status).toBe(200)
    expect((await page.read('plan', team)).answer?.plan.plan).toBe('free')
  })

  it('goes on with a subscription that was started before, and ends every one that takes money', async () => {
    const { page, team } = await start('acme')
    const first = (await page.write('subscribe', team)).answer?.subscribe
    expect((await page.write('subscribe', team)).answer?.subscribe).toEqual(first)

    // Two that were started at the same moment. They agree to the older one.
    const { id: other } = await paypal.payments.createSubscription({ planId: PRO_PLAN, customId: team, idempotencyKey: 'x', returnUrl: ORIGIN, cancelUrl: ORIGIN })
    await db.insert(subscriptions).values({ id: other, teamId: team, createdAt: new Date(Date.now() + 1000) })
    paypal.agree('I-TEST1')
    expect((await page.write('subscribe', team)).status).toBe(409)
    expect((await page.write('cancelPlan', team)).status).toBe(200)
    expect((await paypal.payments.getSubscription('I-TEST1')).state).toBe('CANCELLED')
    expect(await page.write('cancelPlan', team)).toMatchObject({ status: 409, answer: { error: { code: 'NOT_SUBSCRIBED' } } })
  })

  it('keeps the longer time when a payment of an earlier subscription comes late', async () => {
    const acme = await start('acme')
    const now = Date.now()
    const old = await subscribe(acme, new Date(now - 60 * DAY))
    expect((await acme.page.write('cancelPlan', acme.team)).status).toBe(200)
    await subscribe(acme, new Date(now))
    expect((await tellPaypal({ ...old, eventId: 'late', saleId: 'sale-late', paidAt: new Date(now - 40 * DAY).toISOString() })).status).toBe(200)
    for (const { expiresAt } of await db.select().from(entitlements)) expect(expiresAt!.getTime()).toBeGreaterThan(now + 30 * DAY)
    expect((await acme.page.read('plan', acme.team)).answer?.plan.plan).toBe('pro')
  })
})
