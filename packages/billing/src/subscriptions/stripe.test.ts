import type Stripe from 'stripe'
import { describe, expect, it } from 'vitest'
import type { ProviderEvent } from '../index.js'
import { stripeSubscriptions } from './stripe.js'
import { daysFromNow, pages, stripeWorld } from './worlds.test-support.js'

const request = { key: '00000000-0000-4000-8000-000000000001', owner: 'team-1', priceRef: 'price_pro', seats: 1, ...pages }
const DAY = 24 * 60 * 60

/** A paid subscription. */
async function subscribed(startedAt?: Date) {
  const world = stripeWorld(startedAt)
  const ref = world.agree((await world.provider.start(request)).url)
  world.pay(ref)
  const sub = world.subs.get(ref)!
  return { world, ref, sub, item: sub.items.data[0]!, read: () => world.provider.read(ref) }
}

describe('the start', () => {
  it('sends the buyer to a page of Stripe, and leaves the payment methods to Stripe', async () => {
    const { starts, provider } = stripeWorld()
    await provider.start({ ...request, seats: 4, trialDays: 14, email: 'buyer@example.com' })
    expect(starts[0]).toMatchObject({
      mode: 'subscription', line_items: [{ price: 'price_pro', quantity: 4 }], success_url: pages.returnUrl, cancel_url: pages.cancelUrl, customer_email: 'buyer@example.com',
      subscription_data: { trial_period_days: 14, metadata: { openprim: 'subscription', subscription: request.key, owner: 'team-1' } }, idempotencyKey: `subscription:${request.key}`,
    })
    // Refused from the API version 2026-09-30.endive on.
    expect(starts[0]).not.toHaveProperty('payment_method_types')
  })

  it('takes more settings for the page, and keeps its own', async () => {
    const { client, starts } = stripeWorld()
    const provider = stripeSubscriptions('sk_test_1', { stripe: client, plans: { pro: 'price_pro' }, checkout: { automatic_tax: { enabled: true }, metadata: { shop: '1' }, subscription_data: { description: 'Pro', metadata: { shop: '1' } } } })
    await provider.start(request)
    expect(starts[0]).toMatchObject({
      automatic_tax: { enabled: true }, metadata: { shop: '1', subscription: request.key }, subscription_data: { description: 'Pro', metadata: { shop: '1', subscription: request.key } },
    })
  })

  it('uses the customer again, and goes on without one that was deleted', async () => {
    const { starts, provider } = stripeWorld()
    await provider.start({ ...request, customerRef: 'cus_1', email: 'buyer@example.com' })
    expect(starts[0]).toMatchObject({ customer: 'cus_1' })
    expect(starts[0]).not.toHaveProperty('customer_email')
    await provider.start({ ...request, customerRef: 'cus_deleted' })
    expect(starts).toHaveLength(3)
    expect(starts[2]).not.toHaveProperty('customer')
    expect(starts[2]!.idempotencyKey).not.toBe(starts[1]!.idempotencyKey)
  })

  it('lets Stripe save the address for the tax with a customer that it knows, and only there', async () => {
    const { client, starts } = stripeWorld()
    const provider = stripeSubscriptions('sk_test_1', { stripe: client, plans: { pro: 'price_pro' }, checkout: { automatic_tax: { enabled: true }, tax_id_collection: { enabled: true }, customer_update: { shipping: 'auto' } } })
    await provider.start(request)
    await provider.start({ ...request, customerRef: 'cus_deleted' })
    expect(starts.map(({ customer_update }) => customer_update)).toEqual([undefined, { address: 'auto', name: 'auto', shipping: 'auto' }, undefined])
  })

  it('lets the first payment wait until the paid time is over, if Stripe can do that', async () => {
    const { starts, provider } = stripeWorld()
    const later = daysFromNow(20)
    await provider.start({ ...request, firstPaymentAt: later })
    expect(starts[0]).toMatchObject({ subscription_data: { trial_end: Math.floor(later.getTime() / 1000) } })
    await provider.start({ ...request, firstPaymentAt: daysFromNow(1) })
    expect(starts[1]!.subscription_data).not.toHaveProperty('trial_end')
  })

  it('says how a page is, also when the buyer was faster than the one who closes it', async () => {
    const world = stripeWorld()
    const one = await world.provider.start(request)
    expect(await world.provider.readStart(one.startRef)).toEqual({ kind: 'open', url: one.url })
    expect(await world.provider.closeStart(one.startRef)).toEqual({ kind: 'gone' })
    expect(await world.provider.closeStart(one.startRef)).toEqual({ kind: 'gone' })
    const two = await world.provider.start(request)
    const providerRef = world.agree(two.url)
    expect(await world.provider.closeStart(two.startRef)).toEqual({ kind: 'agreed', providerRef })
  })
})

describe('what is paid', () => {
  it('takes the period from the price, where Stripe has it now', async () => {
    const { read, item } = await subscribed()
    expect(await read()).toMatchObject({ status: 'active', key: request.key, priceRef: 'price_pro', seats: 1, paidUntil: new Date(item.current_period_end * 1000), payUrl: undefined })
  })

  it('does not count the period that Stripe has begun and that nobody paid', async () => {
    const { world, ref, read, item } = await subscribed(daysFromNow(-31))
    const paidUntil = new Date(item.current_period_end * 1000)
    world.fail(ref)
    expect(item.current_period_end * 1000).toBeGreaterThan(paidUntil.getTime())
    expect(await read()).toMatchObject({ status: 'late', paidUntil, payUrl: expect.stringContaining('https://invoice.stripe.com/') })
    world.stop(ref)
    expect(await read()).toMatchObject({ status: 'stopped', paidUntil })
  })

  it('waits for the first bank debit, which Stripe calls active from the start', async () => {
    const world = stripeWorld()
    const ref = world.agree((await world.provider.start(request)).url)
    expect(world.subs.get(ref)!.status).toBe('active')
    expect(await world.provider.read(ref)).toMatchObject({ status: 'agreed', paidUntil: undefined })
    // It came back. Nothing was ever paid, so there is no time that days of grace could follow.
    world.subs.get(ref)!.status = 'past_due'
    expect(await world.provider.read(ref)).toMatchObject({ status: 'late', paidUntil: undefined })
  })

  it('finds the last month that was paid behind more than a year of open ones', async () => {
    const { world, ref, item, read } = await subscribed(daysFromNow(-450))
    const paidUntil = new Date(item.current_period_end * 1000)
    for (let month = 0; month < 14; month++) world.fail(ref)
    world.stop(ref)
    expect(await read()).toMatchObject({ status: 'stopped', paidUntil })
  })

  it('counts a month that was given away, also after the pause has ended', async () => {
    const { world, ref, sub, item, read } = await subscribed(daysFromNow(-30))
    const old = new Date(item.current_period_end * 1000)
    world.fail(ref)
    sub.status = 'active'
    const next = new Date(item.current_period_end * 1000)
    const invoice = world.invoices[0]!
    for (const status of ['void', 'uncollectible']) {
      invoice.status = status
      expect((await read()).paidUntil).toEqual(next)
    }
    // A change that nobody paid is void, too, and gives nothing.
    invoice.billing_reason = 'subscription_update'
    expect((await read()).paidUntil).toEqual(old)
  })

  it('does not take the time of something else in the subscription for the time of the plan', async () => {
    const { world, ref, item, read } = await subscribed(daysFromNow(-31))
    const paidUntil = new Date(item.current_period_end * 1000)
    const { lines } = world.invoices[0]!
    const { start } = lines.data[0]!.period
    lines.data.push({ amount: 5000, period: { start, end: start + 365 * DAY }, parent: { subscription_item_details: { subscription_item: 'si_support' } } })
    world.fail(ref)
    expect(await read()).toMatchObject({ status: 'late', paidUntil })
  })

  it('counts from the new plan after a change from a year to a month', async () => {
    const { world, ref, sub, item, read } = await subscribed()
    const [monthly] = world.invoices
    const { start, end } = monthly!.lines.data[0]!.period
    const year = { start, end: end + 330 * DAY }
    // The year was paid before. The rest of it is given back in the invoice of the month.
    world.invoices.push({ ...monthly!, id: 'in_year', intent: monthly!.intent, billing_reason: 'subscription_create', lines: { data: [{ amount: 10_000, period: year }] } })
    Object.assign(monthly!, { billing_reason: 'subscription_update' })
    monthly!.lines.data.push({ amount: -9000, period: year })
    expect((await read()).paidUntil).toEqual(new Date(end * 1000))
    world.fail(ref)
    expect(sub.status).toBe('past_due')
    expect(item.current_period_end).toBeGreaterThan(end)
    expect(await read()).toMatchObject({ status: 'late', paidUntil: new Date(end * 1000) })
    // The last payment is the one of the month, and not the one that reaches further.
    const last = world.pay(ref)
    expect((await read()).payments.filter(({ current }) => current).map(({ paymentRef }) => paymentRef)).toEqual([last])
  })

  it('does not call a month paid while its invoice is a draft', async () => {
    const { world, ref, sub, item, read } = await subscribed(daysFromNow(-30))
    const paidUntil = new Date(item.current_period_end * 1000)
    world.fail(ref)
    Object.assign(sub, { status: 'active' })
    Object.assign(world.invoices[0]!, { status: 'draft' })
    expect(await read()).toMatchObject({ status: 'active', paidUntil })
  })

  it('goes with Stripe while a bank debit is on its way, an invoice has time, or the pause is for free', async () => {
    const { world, ref, sub, item, read } = await subscribed(daysFromNow(-30))
    const old = new Date(item.current_period_end * 1000)
    world.fail(ref)
    sub.status = 'active'
    const next = new Date(item.current_period_end * 1000)
    expect((await read()).paidUntil).toEqual(old)
    world.processing.add(world.invoices[0]!.intent)
    expect((await read()).paidUntil).toEqual(next)
    world.processing.clear()
    Object.assign(sub, { collection_method: 'send_invoice' })
    expect((await read()).paidUntil).toEqual(next)
    Object.assign(sub, { collection_method: 'charge_automatically', pause_collection: { behavior: 'void' } })
    expect((await read()).paidUntil).toEqual(next)
    Object.assign(sub, { pause_collection: { behavior: 'keep_as_draft' } })
    expect((await read()).paidUntil).toEqual(old)
    // The debit bounced.
    sub.status = 'past_due'
    expect(await read()).toMatchObject({ status: 'late', paidUntil: old })
  })

  it('ends when Stripe ended it, and not later', async () => {
    const { world, ref, read } = await subscribed()
    await world.provider.end(ref)
    await world.provider.end(ref) // a second time is no error
    const reading = await read()
    expect(reading.status).toBe('ended')
    expect(reading.paidUntil!.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('does not end the plan when only the difference for a bigger plan went back', async () => {
    const { world, ref, item, read } = await subscribed()
    const first = world.invoices[0]!
    const second = world.pay(ref)
    // An invoice in the same period.
    Object.assign(item, { current_period_start: first.lines.data[0]!.period.start, current_period_end: first.lines.data[0]!.period.end })
    world.invoices[0]!.lines = first.lines
    world.sendBack(second, 1000n)
    const { payments } = await read()
    expect(payments.map(({ current, refunded }) => [current, refunded])).toEqual([[true, true], [true, false]])
  })

  it('does not guess for a status that is new', async () => {
    const { sub, read } = await subscribed()
    sub.status = 'resting'
    await expect(read()).rejects.toThrow('unknown status resting')
  })
})

describe('changes', () => {
  it('takes the difference now, and keeps the item', async () => {
    const { world, ref, item } = await subscribed()
    expect(await world.provider.change({ providerRef: ref, priceRef: 'price_team', seats: 3, ...pages })).toEqual({})
    expect(world.calls.at(-1)![1]).toMatchObject({ items: [{ id: item.id, price: 'price_team', quantity: 3 }], proration_behavior: 'always_invoice', payment_behavior: 'pending_if_incomplete' })
  })

  it('sends the buyer to the invoice when the bank asks, and changes nothing before', async () => {
    const { world, ref, read } = await subscribed()
    world.askBank()
    expect(await world.provider.change({ providerRef: ref, priceRef: 'price_team', seats: 1, ...pages })).toEqual({ url: expect.stringContaining('https://invoice.stripe.com/') })
    expect(await read()).toMatchObject({ status: 'active', priceRef: 'price_pro', payUrl: expect.stringContaining('https://invoice.stripe.com/') })
  })

  it('changes at once for a bank debit, where Stripe can not wait for the payment', async () => {
    const { world, ref } = await subscribed()
    const update = world.client.subscriptions.update.bind(world.client.subscriptions)
    const tried: unknown[] = []
    world.client.subscriptions.update = (async (id: string, params: Stripe.SubscriptionUpdateParams) => {
      tried.push(params.payment_behavior)
      if (params.payment_behavior === 'pending_if_incomplete') throw Object.assign(new Error('not with this payment method'), { type: 'StripeInvalidRequestError', param: 'payment_behavior' })
      return update(id, params)
    }) as typeof update
    expect(await world.provider.change({ providerRef: ref, priceRef: 'price_team', seats: 1, ...pages })).toEqual({})
    expect(tried).toEqual(['pending_if_incomplete', 'allow_incomplete'])
  })

  it('takes back a cancellation, also one with a date', async () => {
    const { world, ref, sub, read } = await subscribed()
    await world.provider.endLater!(ref)
    expect((await read()).endsAt).toBeInstanceOf(Date)
    await world.provider.resume!(ref)
    expect((await read()).endsAt).toBeUndefined()
    sub.cancel_at = 1_900_000_000
    expect((await read()).endsAt).toEqual(new Date(1_900_000_000_000))
    await world.provider.resume!(ref)
    expect(sub.cancel_at).toBeNull()
    // A cancellation comes before a date that somebody chose for later.
    sub.cancel_at = 1_900_000_000
    await world.provider.endLater!(ref)
    expect(sub).toMatchObject({ cancel_at: null, cancel_at_period_end: true })
  })

  it('lets the new card win over the one that is saved with the subscription', async () => {
    const { world, ref, sub } = await subscribed()
    expect(await world.provider.cardPage!({ providerRef: ref, returnUrl: pages.returnUrl })).toBe('https://billing.stripe.com/p/1')
    expect(world.calls.map(([name]) => name)).toEqual(['customers.update', 'subscriptions.update', 'billingPortal.sessions.create'])
    expect(world.calls[0]![1]).toEqual({ invoice_settings: { default_payment_method: 'pm_1' } })
    expect(sub.default_payment_method).toBeNull()
    expect(world.calls.at(-1)![1]).toMatchObject({ customer: sub.customer, flow_data: { type: 'payment_method_update' } })
  })
})

describe('messages', () => {
  const event = (type: string, object: unknown, over: object = {}): ProviderEvent => ({ eventId: 'evt_1', kind: 'other', raw: { id: 'evt_1', object: 'event', type, livemode: false, data: { object }, ...over } })

  it('finds the subscription in each of them', async () => {
    const { provider } = stripeWorld()
    const mark = { openprim: 'subscription', subscription: request.key }
    expect(await provider.newsOf(event('customer.subscription.deleted', { id: 'sub_1', metadata: mark }))).toEqual({ providerRef: 'sub_1', key: request.key })
    expect(await provider.newsOf(event('customer.subscription.created', { id: 'sub_1', metadata: {} }))).toEqual({ providerRef: 'sub_1', key: null })
    expect(await provider.newsOf(event('checkout.session.completed', { subscription: 'sub_1', metadata: mark }))).toEqual({ providerRef: 'sub_1', key: request.key })
    expect(await provider.newsOf(event('invoice.paid', { parent: { subscription_details: { subscription: 'sub_1' } } }))).toEqual({ providerRef: 'sub_1' })
    // The invoice has the metadata of its subscription, so one of another app needs no question to Stripe.
    const invoice = (metadata: object) => event('invoice.paid', { parent: { subscription_details: { subscription: 'sub_1', metadata } } })
    expect(await provider.newsOf(invoice(mark))).toEqual({ providerRef: 'sub_1', key: request.key })
    expect(await provider.newsOf(invoice({ app: 'another' }))).toEqual({ providerRef: 'sub_1', key: null })
    // A webhook with an API version from before 2025-03-31.
    expect(await provider.newsOf(event('invoice.paid', { subscription: 'sub_1' }))).toEqual({ providerRef: 'sub_1' })
  })

  it('leaves everything else alone', async () => {
    const { provider } = stripeWorld()
    const sub = { id: 'sub_1', metadata: {} }
    for (const other of [
      event('customer.subscription.updated', sub, { account: 'acct_1' }),
      event('customer.subscription.updated', sub, { livemode: true }),
      event('checkout.session.completed', { subscription: null, metadata: {} }),
      event('invoice.paid', { parent: null }),
      event('refund.created', { payment_intent: 'pi_of_an_order' }),
      event('payment_intent.succeeded', { id: 'pi_1' }),
      { eventId: 'WH-1', kind: 'other', raw: { event_type: 'BILLING.SUBSCRIPTION.UPDATED', resource: { id: 'I-1' } } } satisfies ProviderEvent,
      { eventId: 'evt_1', kind: 'refund', refundKey: 'r', chargeKey: 'order-1', providerChargeId: 'pi_1', providerRef: 're_1', amount: 1n, currency: 'EUR' } satisfies ProviderEvent,
    ]) expect(await provider.newsOf(other)).toBeUndefined()
  })
})
