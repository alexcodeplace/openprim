/**
 * A SaaS app, from the new account to the paid plan: sign-in → team → invitation → project → report → webhook, with a limit for every month. The
 * tests go through its addresses, as a browser, a customer's program and Stripe do.
 * The packages have tests of their own. This one is about how an app puts them together.
 */
import { auditLog } from '@openprim/audit'
import {
  planPrices, type SubscriptionNews, type SubscriptionPayment, type SubscriptionReading,
} from '@openprim/billing/subscriptions'
import { ownerPlans } from '@openprim/entitlements/plans'
import { ledgerEntries } from '@openprim/ledger'
import type { MailMessage } from '@openprim/mail'
import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/blueprints/saas-admin/wiring/app'
import type { Payments } from '../src/blueprints/saas-admin/wiring/billing'
import { createDb, reports, type Db } from '../src/blueprints/saas-admin/wiring/db'

const ORIGIN = 'https://app.example'
const PASSWORD = 'a long password'
const DAY = 24 * 60 * 60_000

/** Stripe, as far as this app needs it. A message only says which subscription it is about, and the package has the tests with the real ones. */
function createFakeStripe() {
  const known = new Map<string, SubscriptionReading>()
  const outside = async (): Promise<never> => { throw new Error('this app only sells subscriptions') }
  const find = (ref: string) => {
    const subscription = known.get(ref)
    if (!subscription) throw new Error(`Stripe does not know ${ref}`)
    return subscription
  }
  const page = (ref: string) => ({ startRef: ref, url: `https://checkout.example/${ref}` })
  const payments: Payments = {
    events: {
      provider: 'stripe', emitsInvoiceOnCharge: false, charge: outside, refund: outside, reconcileRefund: outside,
      parseWebhook: async (raw) => ({ ...(JSON.parse(raw) as { eventId: string; raw: unknown }), kind: 'other' }),
    },
    subscriptions: {
      provider: 'stripe', changeIsPaid: 'at_once', ...planPrices({ pro: 'price_pro' }),
      async start({ key, priceRef, seats }) {
        const ref = `sub_${known.size + 1}`
        known.set(ref, { providerRef: ref, key, status: 'waiting', priceRef, seats, payments: [] })
        return page(ref)
      },
      readStart: async (ref) => (find(ref).status === 'waiting' ? { kind: 'open', url: page(ref).url } : { kind: 'agreed', providerRef: ref }),
      closeStart: async (ref) => (find(ref).status === 'waiting' ? { kind: 'gone' } : { kind: 'agreed', providerRef: ref }),
      read: async (ref) => ({ ...find(ref) }),
      change: outside,
      async end(ref) { find(ref).status = 'ended' },
      async endLater(ref) { Object.assign(find(ref), { endsAt: find(ref).paidUntil, canceled: true }) },
      newsOf: async (event) => (event.kind === 'other' ? event.raw as SubscriptionNews : undefined),
    },
  }
  return {
    payments,
    /** They agree, or the next month is taken. */
    pay(ref: string, paidAt = new Date()) {
      const subscription = find(ref)
      const before = subscription.payments.map((payment): SubscriptionPayment => ({ ...payment, current: false }))
      const payment = { paymentRef: `pi_${ref}_${before.length + 1}`, amount: 1_900n, currency: 'EUR', paidAt, current: true, refunded: false, refunds: [] }
      Object.assign(subscription, { status: 'active', payments: [payment, ...before], paidUntil: new Date(paidAt.getTime() + 30 * DAY) })
    },
    sendBack(ref: string) {
      const [last, ...before] = find(ref).payments
      find(ref).payments = [{ ...last!, refunds: [{ refundRef: `re_${ref}`, amount: last!.amount, at: new Date() }] }, ...before]
    },
    /** What the webhook gets. */
    message: (ref: string, eventId: string) => JSON.stringify({ eventId, raw: { providerRef: ref, key: find(ref).key } }),
  }
}

describe('blueprint: saas-admin — sign-in → teams → plan → limits → API keys and webhooks', () => {
  let db: Db
  let app: ReturnType<typeof createApp>
  let stripe: ReturnType<typeof createFakeStripe>
  let mails: MailMessage[]
  let calls: { url: string; headers: Headers; body: string }[]
  let work: Promise<void>[]

  beforeEach(async () => {
    db = await createDb()
    stripe = createFakeStripe()
    mails = []
    calls = []
    work = []
    app = createApp(db, {
      origin: ORIGIN,
      mail: { async send(message) { mails.push(message); return { id: String(mails.length), provider: 'test' } } },
      payments: stripe.payments,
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

  const tellStripe = async (ref: string, eventId: string = crypto.randomUUID()) =>
    (await app.fetch(new Request(`${ORIGIN}/api/stripe`, { method: 'POST', body: stripe.message(ref, eventId) }))).status

  /** Gives back the ID of the subscription. */
  async function subscribe({ page, team }: { page: Browser; team: string }): Promise<string> {
    const { answer } = await page.write('subscribe', team)
    const ref = String(answer?.subscribe.url).split('/').at(-1)!
    stripe.pay(ref)
    expect(await tellStripe(ref)).toBe(200)
    return ref
  }

  /** A program of a customer. It says nothing about where it is. */
  const callApi = (key: string | undefined, body: object, call = 'makeReport') => app.fetch(new Request(`${ORIGIN}/api/v1?call=${call}`, {
    method: 'POST', headers: key === undefined ? {} : { authorization: `Bearer ${key}` }, body: JSON.stringify(body),
  }))

  const actionsOf = async (page: Browser, team: string): Promise<string[]> =>
    (await page.read('log', team)).answer?.log.items.map(({ action }: { action: string }) => action)

  it('takes somebody from a new account to the first report', async () => {
    const { page, team, makeReport } = await start('acme')
    expect((await page.read('myTeams')).answer).toMatchObject({ myTeams: [{ id: team, name: 'acme', slug: 'acme', roleKey: 'owner' }] })

    const id = crypto.randomUUID()
    // The answer got lost, and the browser asks again.
    for (let i = 0; i < 2; i++) expect(await makeReport(id)).toEqual({ status: 200, answer: { makeReport: { id } } })
    expect((await page.read('report', team, { id })).answer?.report.content).toBeNull()
    await app.timer()
    expect((await page.read('report', team, { id })).answer?.report.content).toContain('Website of acme')

    expect((await page.read('plan', team)).answer).toMatchObject({ plan: { plan: 'free', monthly: { reports: { limit: 3, used: 1, left: 2 } } } })
    expect((await actionsOf(page, team)).sort()).toEqual(['project.created', 'report.requested'])
  })

  it('invites somebody, who signs up, comes in and may do what the role says', async () => {
    const { page, team } = await start('acme')
    const email = 'bob@example.com'
    expect((await page.write('invite', team, { email, role: 'member' })).status).toBe(200)
    expect((await page.read('invitations', team)).answer?.invitations).toMatchObject([{ email, roleKey: 'member' }])
    const lost = linkTo(email)
    const { id } = (await page.read('invitations', team)).answer?.invitations[0]
    expect((await page.write('sendInvitationAgain', team, { id })).status).toBe(200)
    const secret = linkTo(email)
    expect((await openBrowser().write('findInvitation', undefined, { secret: lost })).answer).toEqual({ findInvitation: null })
    expect((await openBrowser().write('findInvitation', undefined, { secret })).answer?.findInvitation).toMatchObject({ email, team: { name: 'acme' } })

    const bob = await signUp(email)
    expect((await bob.write('join', undefined, { secret })).status).toBe(200)
    expect((await bob.read('projects', team)).answer?.projects).toHaveLength(1)
    // The link works once.
    expect(await bob.write('join', undefined, { secret })).toMatchObject({ status: 410, answer: { error: { code: 'INVITATION_OVER' } } })
    expect((await page.read('members', team)).answer?.members.map((each: { person: { email: string }; roleKey: string }) => [each.person.email, each.roleKey]).sort())
      .toEqual([['acme@example.com', 'owner'], [email, 'member']])

    for (const [call, input] of [
      ['invite', { email: 'eve@example.com', role: 'member' }], ['issueKey', { name: 'x' }], ['subscribe', {}],
      ['addWebhook', { name: 'x', url: 'https://hooks.example.com', events: ['report.ready'] }],
    ] as const) expect(await bob.write(call, team, input)).toMatchObject({ status: 403, answer: { error: { code: 'PERMISSION_DENIED' } } })

    const { userId } = (await page.read('members', team)).answer?.members.find((each: { roleKey: string }) => each.roleKey === 'member')
    expect((await page.write('removeMember', team, { userId })).status).toBe(200)
    expect((await bob.read('projects', team)).status).toBe(403)
    expect(await actionsOf(page, team)).toEqual(expect.arrayContaining(['invitation.invited', 'invitation.accepted', 'member.removed']))
  })

  it('lets nobody in with a link that was passed on', async () => {
    const [acme, eve] = [await start('acme'), await start('eve')]
    await acme.page.write('invite', acme.team, { email: 'bob@example.com', role: 'admin' })
    const secret = linkTo('bob@example.com')
    expect((await openBrowser().write('join', undefined, { secret })).status).toBe(401)
    expect(await eve.page.write('join', undefined, { secret })).toMatchObject({ status: 403, answer: { error: { code: 'INVITATION_OTHER_ADDRESS' } } })
    expect((await eve.page.read('myTeams')).answer?.myTeams).toHaveLength(1)
    expect(await actionsOf(acme.page, acme.team)).not.toContain('invitation.accepted')
  })

  it('always has an owner, who can hand the team over and leave', async () => {
    const [acme, globex] = [await start('acme'), await start('globex')]
    await acme.page.write('invite', acme.team, { email: 'globex@example.com', role: 'admin' })
    expect((await globex.page.write('join', undefined, { secret: linkTo('globex@example.com') })).status).toBe(200)
    const members: { userId: string; roleKey: string }[] = (await acme.page.read('members', acme.team)).answer?.members
    const idOf = (role: string) => members.find(({ roleKey }) => roleKey === role)?.userId

    expect((await globex.page.write('removeMember', acme.team, { userId: idOf('owner') })).status).toBe(403)
    expect(await acme.page.write('leaveTeam', acme.team)).toMatchObject({ status: 409, answer: { error: { code: 'LAST_OWNER' } } })
    // Nothing is in the log about what did not happen.
    expect(await actionsOf(acme.page, acme.team)).not.toContain('member.left')

    expect((await acme.page.write('handOver', acme.team, { userId: idOf('admin'), leave: true })).status).toBe(200)
    expect((await acme.page.read('projects', acme.team)).status).toBe(403)
    expect((await globex.page.read('members', acme.team)).answer?.members).toMatchObject([{ userId: idOf('admin'), roleKey: 'owner' }])
    expect(await actionsOf(globex.page, acme.team)).toContain('member.handed-over')
  })

  it('gives the last seat of the plan to one of two people, and the other one comes in after an upgrade', async () => {
    const acme = await start('acme')
    const people = []
    for (const name of ['bob', 'eve']) {
      await acme.page.write('invite', acme.team, { email: `${name}@example.com`, role: 'member' })
      const secret = linkTo(`${name}@example.com`)
      people.push({ page: await signUp(`${name}@example.com`), secret })
    }
    const both = await Promise.all(people.map(({ page, secret }) => page.write('join', undefined, { secret })))
    expect(both.map(({ status }) => status).sort()).toEqual([200, 402])
    expect(both.find(({ status }) => status === 402)?.answer?.error.code).toBe('PLAN_LIMIT')
    expect((await acme.page.read('plan', acme.team)).answer?.plan.limits.seats).toEqual({ limit: 2, used: 2, left: 0 })

    await subscribe(acme)
    const late = people[both.findIndex(({ status }) => status === 402)]!
    expect((await late.page.write('join', undefined, { secret: late.secret })).status).toBe(200)
    expect((await acme.page.read('members', acme.team)).answer?.members).toHaveLength(3)
  })

  it('never shows a team what belongs to another one', async () => {
    const [acme, globex] = [await start('acme'), await start('globex')]
    for (const each of [acme, globex]) await subscribe(each)
    const id = crypto.randomUUID()
    await acme.makeReport(id)
    const { id: hook } = (await acme.page.write('addWebhook', acme.team, { name: 'Acme', url: 'https://hooks.example.com/acme', events: ['report.ready'] })).answer?.addWebhook.webhook
    const { id: keyId } = (await acme.page.write('issueKey', acme.team, { name: 'Backup' })).answer?.issueKey
    const globexKey: string = (await globex.page.write('issueKey', globex.team, { name: 'Backup' })).answer?.issueKey.key

    // With the address of the other team, they may do nothing there.
    for (const call of ['projects', 'members', 'invitations', 'plan', 'keys', 'webhooks', 'log']) {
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
    // A program is no person, so it can't make a team or invite somebody.
    for (const call of ['createTeam', 'invite', 'join']) expect((await callApi(globexKey, {}, call)).status).toBe(404)
    expect((await globex.page.read('webhooks', globex.team)).answer).toEqual({ webhooks: [] })
    const { answer } = await globex.page.read('log', globex.team)
    expect(new Set(answer?.log.items.map(({ tenantId }: { tenantId: string }) => tenantId))).toEqual(new Set([globex.team]))

    expect((await acme.page.write('removeWebhook', acme.team, { id: hook })).status).toBe(200)
    expect(await actionsOf(acme.page, acme.team)).toEqual(expect.arrayContaining(['webhook.added', 'webhook.removed', 'key.issued']))

    // Without signing in, there is nothing at all.
    expect((await openBrowser().read('projects', acme.team)).status).toBe(401)
  })

  it('refuses what is not part of the plan, before the first payment and after the last one', async () => {
    const acme = await start('acme')
    const hook = { name: 'Acme', url: 'https://hooks.example.com/acme', events: ['report.ready'] }
    const refused = { status: 402, answer: { error: { code: 'PLAN_REQUIRED' } } }
    expect(await acme.page.write('issueKey', acme.team, { name: 'Backup' })).toMatchObject(refused)
    expect(await acme.page.write('addWebhook', acme.team, hook)).toMatchObject(refused)

    await subscribe(acme)
    const key: string = (await acme.page.write('issueKey', acme.team, { name: 'Backup' })).answer?.issueKey.key
    expect((await acme.page.read('keys', acme.team)).answer?.keys).toMatchObject([{ name: 'Backup' }])
    expect((await acme.page.write('addWebhook', acme.team, hook)).status).toBe(200)
    const id = crypto.randomUUID()
    expect((await callApi(key, { projectId: acme.projectId, id })).status).toBe(200)
    await app.timer()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.headers.get('webhook-signature')).toMatch(/^v1,/)
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ type: 'report.ready', data: { reportId: id, projectId: acme.projectId } })

    await db.update(ownerPlans).set({ until: new Date(Date.now() - 1000) })
    expect((await callApi(key, { projectId: acme.projectId, id: crypto.randomUUID() })).status).toBe(402)
    expect((await callApi('wrong.key', {})).status).toBe(401)
    expect(await (await callApi(undefined, {})).json()).toMatchObject({ error: { code: 'KEY_MISSING' } })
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
    expect((await acme.page.read('plan', acme.team)).answer?.plan.monthly.reports).toEqual({ limit: 3, used: 3, left: 0 })

    await subscribe(acme)
    expect((await acme.makeReport()).status).toBe(200)
    expect((await acme.page.read('plan', acme.team)).answer?.plan).toMatchObject({ plan: 'pro', monthly: { reports: { limit: 500, used: 4, left: 496 } } })
  })

  it('gives the plan once for a payment, however often Stripe reports it, and keeps it until the end after a cancellation', async () => {
    const acme = await start('acme')
    const ref = await subscribe(acme)
    const plan = async () => ({
      ends: (await db.select({ until: ownerPlans.until }).from(ownerPlans)).map(({ until }) => until?.getTime()),
      booked: (await db.select({ delta: ledgerEntries.delta }).from(ledgerEntries)).map(({ delta }) => delta),
      logged: (await db.select().from(auditLog).where(sql`action = 'plan.changed'`)).length,
    })
    const first = await plan()
    expect(first).toMatchObject({ booked: [1_900n], logged: 1 })
    expect(first.ends[0]).toBeGreaterThan(Date.now() + 29 * DAY)

    // The same message again, and other messages about the same payment.
    for (const eventId of ['again', 'again', 'another']) expect(await tellStripe(ref, eventId)).toBe(200)
    expect((await acme.page.write('refreshPlan', acme.team)).status).toBe(200)
    expect(await plan()).toEqual(first)
    expect(await acme.page.write('subscribe', acme.team)).toMatchObject({ status: 409, answer: { error: { code: 'ALREADY_SUBSCRIBED' } } })

    // They click twice.
    for (let i = 0; i < 2; i++) expect((await acme.page.write('cancelPlan', acme.team)).status).toBe(200)
    // They have paid for this month.
    expect((await acme.page.read('plan', acme.team)).answer?.plan.plan).toBe('pro')
    expect((await actionsOf(acme.page, acme.team)).filter((action) => action === 'plan.cancelled')).toHaveLength(1)

    await app.timer()
    expect(mails.filter(({ subject }) => subject === 'Thank you for your payment').map(({ to }) => to)).toEqual(['acme@example.com'])
  })

  it('takes the plan away when the payment is refunded', async () => {
    const acme = await start('acme')
    const ref = await subscribe(acme)
    stripe.sendBack(ref)
    expect(await tellStripe(ref)).toBe(200)
    expect((await acme.page.read('plan', acme.team)).answer?.plan.plan).toBe('free')
    expect((await acme.page.write('issueKey', acme.team, { name: 'Backup' })).status).toBe(402)
    expect((await db.select({ delta: ledgerEntries.delta }).from(ledgerEntries)).reduce((sum, { delta }) => sum + delta, 0n)).toBe(0n)
  })

  it('has nothing to cancel without a subscription', async () => {
    const { page, team } = await start('acme')
    expect(await page.write('cancelPlan', team)).toMatchObject({ status: 404, answer: { error: { code: 'NO_SUBSCRIPTION' } } })
  })
})
