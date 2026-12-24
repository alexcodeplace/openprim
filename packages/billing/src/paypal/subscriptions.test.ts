import { describe, expect, it } from 'vitest'
import { daysFromNow, pages, paypalWorld, PRICE } from '../subscriptions/worlds.test-support.js'
import { paypal as openprimPaypal, type PaypalBillingCycle, type PaypalSubscription } from './index.js'
import { type PaypalSubscriptionCalls, paypalSubscriptions } from './subscriptions.js'

const money = { currency: 'EUR', amountMinor: PRICE }
const month: PaypalBillingCycle = { tenure: 'REGULAR', sequence: 2, unit: 'MONTH', count: 1, total: 0 }
const plans = { pro: 'P-' + 'A'.repeat(24) }

/** What we make of what PayPal says. */
function read(over: Partial<PaypalSubscription>) {
  const subscription: PaypalSubscription = { id: 'I-1', planId: plans.pro, state: 'ACTIVE', customId: 'key', startAt: '2026-01-31T10:00:00.000Z', createdAt: '2026-01-31T09:59:00.000Z', cycles: [month], ...over }
  const calls = { getSubscription: async () => subscription, listSubscriptionTransactions: async () => [] } as unknown as PaypalSubscriptionCalls
  return paypalSubscriptions(calls, { plans }).read('I-1')
}
const paidAt = (at: string) => ({ lastPayment: { at, amount: money } })

describe('what is paid at PayPal', () => {
  it('is a period from the last payment, and never what PayPal plans to take next', async () => {
    const last = paidAt('2026-01-31T10:00:00.000Z')
    expect(await read(last)).toMatchObject({ status: 'active', paidUntil: new Date('2026-02-28T10:00:00Z') })
    expect((await read({ ...last, nextBillingAt: '2026-02-28T10:00:00.000Z' })).paidUntil).toEqual(new Date('2026-02-28T10:00:00Z'))
    // A payment failed, and PayPal tries again on March 5.
    expect(await read({ ...last, outstanding: money, nextBillingAt: '2026-03-05T10:00:00.000Z' })).toMatchObject({ status: 'late', paidUntil: new Date('2026-02-28T10:00:00Z') })
    // That one worked, and the next month begins as if nothing had happened.
    expect((await read({ ...paidAt('2026-03-05T10:00:00.000Z'), nextBillingAt: '2026-03-31T10:00:00.000Z' })).paidUntil).toEqual(new Date('2026-03-31T10:00:00Z'))
    // PayPal has no next time after the end, and what was paid stays.
    expect(await read({ ...last, state: 'CANCELLED' })).toMatchObject({ status: 'ended', paidUntil: new Date('2026-02-28T10:00:00Z') })
  })

  it('leaves it open when PayPal does not say the rhythm', async () => {
    expect((await read({ ...paidAt('2026-01-31T10:00:00.000Z'), cycles: [], state: 'CANCELLED' })).paidUntil).toBeUndefined()
  })

  it('knows the trial of a plan, and one that the start asked for', async () => {
    const trial: PaypalBillingCycle = { tenure: 'TRIAL', sequence: 1, unit: 'WEEK', count: 1, total: 2 }
    expect(await read({ cycles: [trial, month] })).toMatchObject({ status: 'trial', paidUntil: new Date('2026-02-14T10:00:00Z') })
    expect(await read({ createdAt: '2026-01-17T10:00:00.000Z' })).toMatchObject({ status: 'trial', paidUntil: new Date('2026-01-31T10:00:00Z') })
    // The first real payment, on the day the trial ends.
    expect(await read({ cycles: [trial, month], ...paidAt('2026-02-14T10:05:00.000Z') })).toMatchObject({ status: 'active', paidUntil: new Date('2026-03-14T10:05:00Z') })
  })

  it('is nothing before the first payment', async () => {
    expect(await read({ state: 'APPROVED' })).toMatchObject({ status: 'agreed', paidUntil: undefined })
    expect(await read({})).toMatchObject({ status: 'agreed', paidUntil: undefined })
    expect(await read({ state: 'APPROVAL_PENDING' })).toMatchObject({ status: 'waiting' })
  })

  it('does not take an older payment for the last one when the list of PayPal is behind', async () => {
    const world = paypalWorld(daysFromNow(-30))
    const ref = world.agree((await world.provider.start({ key: 'key', owner: 'team-1', priceRef: world.prices.pro, seats: 1, ...pages })).url)
    const old = world.pay(ref)
    world.sendBack(old, PRICE)
    const event = world.paid(world.pay(ref))
    world.calls.listSubscriptionTransactions = async () => [{ id: old, state: 'REFUNDED', at: daysFromNow(-30).toISOString(), gross: money }]
    const { payments } = await world.provider.read(ref, await world.provider.newsOf(event))
    expect(payments.map(({ current, refunded }) => [current, refunded])).toEqual([[false, true], [true, false]])
  })
})

it('knows from the message whose subscription it is about', async () => {
  const { provider } = paypalWorld()
  const about = (resource: object) => provider.newsOf({ eventId: 'WH-1', kind: 'other', raw: { event_type: 'BILLING.SUBSCRIPTION.ACTIVATED', resource } })
  expect(await about({ id: 'I-1', custom_id: 'another-app-7' })).toEqual({ providerRef: 'I-1', key: 'another-app-7' })
  expect(await about({ id: 'I-1' })).toEqual({ providerRef: 'I-1' })
})

it('sends seats, a trial and the rhythm of the plan through the real client', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const answer = {
    id: 'I-ABCDEF123456', plan_id: plans.pro, status: 'APPROVAL_PENDING', custom_id: 'key-1', quantity: '3', start_time: '2027-01-15T10:00:00Z', create_time: '2027-01-01T10:00:00Z',
    links: [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=BA-1', method: 'GET' }],
    plan: { billing_cycles: [
      { sequence: 1, tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 }, total_cycles: 0, pricing_scheme: { fixed_price: { currency_code: 'EUR', value: '10.00' } } },
    ] },
  }
  const paypal = openprimPaypal({
    clientId: 'test-id', clientSecret: 'test-secret', webhookId: 'test-webhook', apiBaseUrl: 'https://api-m.sandbox.paypal.com',
    fetch: (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('/oauth2/token')) return Response.json({ access_token: 'test-token', expires_in: 300 })
      if (init?.method === 'POST') bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return Response.json(answer, { status: init?.method === 'POST' ? 201 : 200 })
    }) as typeof fetch,
  })
  const provider = paypalSubscriptions(paypal, { plans })
  const started = await provider.start({ key: 'key-1', owner: 'team-1', priceRef: plans.pro, seats: 3, firstPaymentAt: new Date('2027-01-15T10:00:00Z'), ...pages })
  expect(started).toEqual({ startRef: answer.id, providerRef: answer.id, url: answer.links[0]!.href })
  expect(bodies[0]).toMatchObject({ plan_id: plans.pro, custom_id: 'key-1', quantity: '3', start_time: '2027-01-15T10:00:00.000Z' })
  expect(await paypal.getSubscription(answer.id)).toMatchObject({ createdAt: '2027-01-01T10:00:00.000Z', cycles: [{ tenure: 'REGULAR', sequence: 1, unit: 'MONTH', count: 1, total: 0 }] })
  await expect(paypal.createSubscription({ planId: plans.pro, customId: 'key-1', idempotencyKey: 'key-1', ...pages, quantity: 0 })).rejects.toThrow('quantity')
})
