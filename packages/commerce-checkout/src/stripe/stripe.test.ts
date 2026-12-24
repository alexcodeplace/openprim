// Takes whole checkouts through the Stripe adapter, on PostgreSQL, against a Stripe that keeps its payments.
import { eq, like } from 'drizzle-orm'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { stripe, type StripeCreds } from '@openprim/billing/stripe'
import { variantPrice } from '@openprim/commerce-catalog'
import { fulfillOrder, type FulfillmentDbSchema } from '@openprim/commerce-fulfillment'
import { order, orderLine, refundIntent } from '@openprim/commerce-orders'
import { createPromotion, promo, type PromotionsSchema } from '@openprim/commerce-promotions'
import type { Querier, TransactionalDatabase } from '@openprim/db'
import { ledgerEntries } from '@openprim/ledger'
import { type AccountsDbSchema, pushAccountsSchema } from '@openprim/ledger/accounts'
import { isPaymentUnclearError } from '../errors.js'
import { startPg } from '../pg-harness.js'
import { baseCheckoutInput, buildDigitalCart, countGrantsForOrder, seedDigitalVariant, VARIANT_DIGITAL } from '../test-fixtures.js'
import { fakeFulfillmentPorts } from '../testing/index.js'
import { checkoutPayment, type PaymentsDbSchema, pushPaymentsSchema, stripeCheckout, type StripeCheckoutSetup } from './index.js'

type Intent = { id: string; status: string; amount: number; amount_received: number; currency: string; client_secret: string; metadata: Record<string, string> } & Record<string, unknown>
type Refund = { id: string; status: string; amount: number; currency: string; payment_intent: string; metadata: Record<string, string> }
type Db = TransactionalDatabase<PaymentsDbSchema>

/** Gives the same payment or refund for a key it knows. */
function fakeStripe(prefix: string) {
  const intents = new Map<string, Intent>()
  const refunds: Refund[] = []
  const known = new Map<string, unknown>()
  const server = {
    intents, refunds, calls: [] as string[], refundStatus: 'succeeded', loseAnswers: 0, down: false,
    whileCancelling: (_intent: Intent): void => {},
    whileReading: async (_id: string): Promise<void> => {},
    pay: (id: string, status = 'succeeded') => { Object.assign(intents.get(id)!, { status, amount_received: status === 'succeeded' ? intents.get(id)!.amount : 0 }) },
    forgetKeys: () => { known.clear() },
  }
  const write = <T extends object>(key: string, make: () => T): T => {
    if (!known.has(key)) known.set(key, make())
    if (server.loseAnswers > 0) {
      server.loseAnswers -= 1
      throw new Error('connection lost')
    }
    return { ...known.get(key) as T }
  }
  const find = (id: string): Intent => {
    if (server.down) throw new Error('connection lost')
    const intent = intents.get(id)
    if (!intent) throw new Error(`No such payment_intent: ${id}`)
    return intent
  }
  const client = {
    paymentIntents: {
      create: async ({ amount, currency, metadata }: Intent, { idempotencyKey }: { idempotencyKey: string }) => write(idempotencyKey, () => {
        const id = `pi_${prefix}${intents.size + 1}`
        const intent: Intent = { id, status: 'requires_payment_method', amount, amount_received: 0, currency, client_secret: `${id}_secret_1`, metadata }
        intents.set(id, intent)
        return intent
      }),
      retrieve: async (id: string) => {
        await server.whileReading(id)
        return { ...find(id) }
      },
      cancel: async (id: string) => {
        server.calls.push(`cancel ${id}`)
        const intent = find(id)
        server.whileCancelling(intent)
        if (!intent.status.startsWith('requires_')) throw new Error('You cannot cancel this PaymentIntent')
        intent.status = 'canceled'
        return { ...intent }
      },
    },
    refunds: {
      create: async ({ amount, payment_intent, metadata }: Refund, { idempotencyKey }: { idempotencyKey: string }) => {
        server.calls.push(`refund ${amount}`)
        return write(idempotencyKey, () => {
          const refund = { id: `re_${prefix}${refunds.length + 1}`, status: server.refundStatus, amount, currency: 'usd', payment_intent, metadata }
          refunds.push(refund)
          return refund
        })
      },
      list: async ({ payment_intent: id }: { payment_intent: string }) => ({ data: refunds.filter((refund) => refund.payment_intent === id), has_more: false }),
    },
    // The signature of a webhook has its own tests.
    webhooks: { constructEventAsync: async (raw: string) => JSON.parse(raw) as unknown },
  }
  return { server, payments: stripe({ secretKey: 'sk_test_1', webhookSecret: 'whsec_1', stripe: client as unknown as NonNullable<StripeCreds['stripe']> }) }
}

const staff = { userId: 'staff-1', capabilities: ['orders.manage'] }

describe('a checkout paid with Stripe', () => {
  let db: Db
  let pool: pg.Pool
  let stop: (() => Promise<void>) | undefined
  let shops = 0

  beforeAll(async () => {
    const started = await startPg()
    db = started.db as unknown as Db
    pool = started.pool
    stop = started.stop
    await pushAccountsSchema(db as unknown as Querier<AccountsDbSchema>)
    await pushPaymentsSchema(db)
    await seedDigitalVariant(db, { variantId: VARIANT_DIGITAL, amount: 1000n })
  }, 120_000)
  afterAll(async () => { await stop?.() }, 30_000)
  // The timer looks at every open order, so earlier tests must not leave any.
  beforeEach(async () => { await pool.query('UPDATE checkout_payment SET done = true') })

  function open(over: Partial<StripeCheckoutSetup> = {}) {
    shops += 1
    const { server, payments } = fakeStripe(`shop${shops}x`)
    const ports = fakeFulfillmentPorts({ db: db as unknown as TransactionalDatabase<FulfillmentDbSchema> })
    const reports: string[] = []
    const onSettle = vi.fn(async () => {})
    const onFail = vi.fn(async () => {})
    const shop = stripeCheckout({
      db, payments, deliver: (paid) => fulfillOrder(ports, paid, { automatic: true }), report: (message) => { reports.push(message) }, onSettle, onFail, ...over,
    })
    let events = 0
    return {
      ...shop, server, payments, reports, onSettle, onFail,
      checkout: async (input = baseCheckoutInput()) => {
        const { orderId, clientSecret } = await shop.start(input)
        const { paymentId } = await row(orderId)
        expect(clientSecret).toBe(`${paymentId}_secret_1`)
        return { orderId, paymentId: paymentId! }
      },
      event: async (type: string, object: object, request: string | null = null) => {
        const body = JSON.stringify({ id: `evt_${shops}_${events += 1}`, type, data: { object }, request: { id: request } })
        return (await shop.webhook(new Request('https://shop.example/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'sig' }, body }))).status
      },
    }
  }
  const row = async (orderId: string) => (await db.select().from(checkoutPayment).where(eq(checkoutPayment.orderId, orderId)))[0]!
  const orderOf = async (orderId: string) => (await db.select().from(order).where(eq(order.id, orderId)))[0]
  const lineOf = async (orderId: string, amount: bigint) => [{ orderLineId: (await db.select().from(orderLine).where(eq(orderLine.orderId, orderId)))[0]!.id, qty: 1, amount }]
  const booked = async (orderId: string) => (await db.select().from(ledgerEntries).where(like(ledgerEntries.reason, `%${orderId}%`))).map(({ delta }) => delta).sort()
  const wait = (orderId: string, time: string) => pool.query(
    'UPDATE checkout_payment SET created_at = created_at - $2::interval, checked_at = checked_at - $2::interval WHERE order_id = $1', [orderId, time])
  const failure = (intent: Intent, type: string) => ({ ...intent, last_payment_error: { code: 'payment_intent_payment_attempt_failed', payment_method: { type } } })

  it('books, marks and delivers a payment once, from the return page and the webhook', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    expect(await shop.finish(orderId)).toEqual({ status: 'charging', clientSecret: `${paymentId}_secret_1` })
    shop.server.pay(paymentId)
    const paid = () => shop.event('payment_intent.succeeded', shop.server.intents.get(paymentId)!)
    const [status, first, second] = await Promise.all([shop.finish(orderId), paid(), paid()])
    expect([status, first, second]).toEqual([{ status: 'paid' }, 200, 200])
    expect([await booked(orderId), await countGrantsForOrder(db as never, orderId)]).toEqual([[1190n], 1])
    expect(shop.onSettle).toHaveBeenCalledTimes(1)
    expect(await shop.finishOpen()).toBe(0)
  })

  it('makes no order for a total that Stripe can never take', async () => {
    const shop = open()
    // 1.001 KWD and 19 % tax are 1.191 KWD, and Stripe wants a 0 at the end.
    await db.insert(variantPrice).values({ variantId: VARIANT_DIGITAL, currency: 'KWD', amount: 1001n, priceMode: 'exclusive' })
    const input = baseCheckoutInput()
    const cart = { ...buildDigitalCart(VARIANT_DIGITAL, 1001n, 'KWD'), id: input.cart.id }
    await expect(shop.start({ ...input, cart, currency: 'KWD' })).rejects.toMatchObject({ code: 'INVALID_AMOUNT', context: { value: '1191' } })
    expect(await db.select().from(order).where(eq(order.idempotencyKey, input.idempotencyKey))).toEqual([])
    expect(shop.server.intents.size).toBe(0)
  })

  it('saves no refund of an amount that Stripe can never send', async () => {
    const shop = open()
    await db.insert(variantPrice).values({ variantId: VARIANT_DIGITAL, currency: 'BHD', amount: 1000n, priceMode: 'exclusive' })
    const input = baseCheckoutInput()
    const cart = { ...buildDigitalCart(VARIANT_DIGITAL, 1000n, 'BHD'), id: input.cart.id }
    const { orderId, paymentId } = await shop.checkout({ ...input, cart, currency: 'BHD' })
    shop.server.pay(paymentId)
    expect(await shop.finish(orderId)).toEqual({ status: 'paid' })
    await expect(shop.refund(staff, orderId, await lineOf(orderId, 401n), 'odd')).rejects.toMatchObject({ code: 'INVALID_AMOUNT', context: { value: '401' } })
    expect(await db.select().from(refundIntent).where(eq(refundIntent.orderId, orderId))).toEqual([])
    expect(shop.server.calls).toEqual([])
  })

  it('says that a repeated start is paid, and shows no form again', async () => {
    const shop = open()
    const input = baseCheckoutInput()
    const { orderId, paymentId } = await shop.checkout(input)
    expect(await shop.start(input)).toMatchObject({ orderId, status: 'charging', clientSecret: `${paymentId}_secret_1` })
    shop.server.pay(paymentId, 'processing')
    expect(await shop.start(input)).toEqual({ orderId, status: 'charging' })
    shop.server.pay(paymentId)
    expect(await shop.start(input)).toEqual({ orderId, status: 'paid' })
  })

  it('finds the payment again when Stripe\'s answer got lost', async () => {
    const shop = open()
    const input = baseCheckoutInput()
    shop.server.loseAnswers = 2
    await expect(shop.start(input)).rejects.toThrow('payment failed')
    const { orderId, clientSecret } = await shop.start(input)
    expect(clientSecret).toBe(`${(await row(orderId)).paymentId}_secret_1`)
    expect(shop.server.intents.size).toBe(1)
  })

  it('ends an order whose bank debit bounces, and Stripe takes no money for it later', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    const intent = shop.server.intents.get(paymentId)!
    // A refused card changes nothing.
    expect(await shop.event('payment_intent.payment_failed', failure(intent, 'card'), 'req_1')).toBe(200)
    expect((await orderOf(orderId))?.status).toBe('charging')
    expect(await shop.event('payment_intent.payment_failed', failure(intent, 'sepa_debit'))).toBe(200)
    expect(await orderOf(orderId)).toMatchObject({ status: 'failed', failureReason: 'stripe: refused' })
    expect(intent.status).toBe('canceled')
    expect(await shop.event('payment_intent.canceled', intent)).toBe(200)
    expect(shop.onFail).toHaveBeenCalledTimes(1)
  })

  it('gives up on an order that nobody paid for a day, and ends its payment first', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    await wait(orderId, '2 hours')
    expect(await shop.finishOpen()).toBe(1)
    expect((await orderOf(orderId))?.status).toBe('charging')
    await wait(orderId, '23 hours')
    shop.server.down = true
    await shop.finishOpen()
    expect((await orderOf(orderId))?.status).toBe('charging')
    shop.server.down = false
    await wait(orderId, '2 hours')
    await shop.finishOpen()
    expect([shop.server.intents.get(paymentId)!.status, (await orderOf(orderId))?.failureReason]).toEqual(['canceled', 'stripe: abandoned'])
  })

  /** A promo code that works once. */
  async function onceCode(valueBps: number): Promise<{ promoCode: string; uses: () => Promise<number> }> {
    const promoCode = `C${crypto.randomUUID().slice(0, 8).toUpperCase()}`
    await (db as unknown as TransactionalDatabase<PromotionsSchema>).transaction((tx) => createPromotion(tx, { vendorId: null }, {
      operationId: promoCode, definition: { code: promoCode, kind: 'percentage', valueBps, scope: { kind: 'all' }, eligibility: {}, active: true, maxUses: 1 },
    }))
    return { promoCode, uses: async () => (await db.select().from(promo).where(eq(promo.code, promoCode)))[0]!.uses }
  }

  it('takes what the cart page showed, and gives the promo code back when nobody pays', async () => {
    const { promoCode, uses } = await onceCode(1000)
    const shop = open({ shipping: (_tx, { delivery }) => delivery.service === 'post' ? 490n : null })
    const input = { ...baseCheckoutInput(), promoCode, delivery: { service: 'post' } }
    const { total } = await shop.quote(input)
    expect([total, await uses()]).toEqual([1654n, 0])
    const { orderId, paymentId } = await shop.checkout(input)
    expect([shop.server.intents.get(paymentId)!.amount, (await orderOf(orderId))?.total, await uses()]).toEqual([1654, total, 1])
    await wait(orderId, '25 hours')
    await shop.finishOpen()
    await shop.finishOpen()
    expect([(await orderOf(orderId))?.status, await uses(), shop.onFail.mock.calls.length]).toEqual(['failed', 0, 1])
  })

  it('delivers an order that costs nothing, and asks Stripe for no payment', async () => {
    const { promoCode } = await onceCode(10_000)
    const shop = open()
    const input = { ...baseCheckoutInput(), promoCode }
    const started = await shop.start(input)
    expect(started).toEqual({ orderId: expect.any(String), status: 'paid' })
    expect(await shop.start(input)).toEqual(started)
    expect([shop.server.intents.size, shop.onSettle.mock.calls.length, await booked(started.orderId)]).toEqual([0, 1, []])
    expect([await countGrantsForOrder(db as never, started.orderId), (await row(started.orderId)).done, shop.reports]).toEqual([1, true, []])
  })

  it.each([['pays', 'succeeded', 'paid'], ['starts a bank debit', 'processing', 'charging']])('keeps the order when the buyer %s while it is given up', async (_name, status, expected) => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    await wait(orderId, '25 hours')
    shop.server.whileCancelling = () => { shop.server.pay(paymentId, status) }
    await shop.finishOpen()
    expect((await orderOf(orderId))?.status).toBe(expected)
    expect(shop.onFail).not.toHaveBeenCalled()
  })

  it('keeps an order that gets a day old while Stripe is asked, until its payment has ended', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.whileReading = async () => {
      shop.server.whileReading = async () => {}
      await wait(orderId, '25 hours')
    }
    expect(await shop.finish(orderId)).toMatchObject({ status: 'charging' })
    expect(shop.server.intents.get(paymentId)!.status).toBe('requires_payment_method')
    await shop.finishOpen()
    expect([shop.server.intents.get(paymentId)!.status, (await orderOf(orderId))?.failureReason]).toEqual(['canceled', 'stripe: abandoned'])
  })

  it('reports money for an order that has failed, and books its refund', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    await pool.query(`UPDATE "order" SET status = 'failed' WHERE id = $1`, [orderId])
    shop.server.pay(paymentId)
    expect(await shop.event('payment_intent.succeeded', shop.server.intents.get(paymentId)!)).toBe(200)
    expect(shop.reports.join()).toContain('Refund it at Stripe')
    shop.server.refunds.push({ id: 're_by_hand', status: 'succeeded', amount: 1190, currency: 'usd', payment_intent: paymentId, metadata: {} })
    expect(await shop.event('refund.updated', shop.server.refunds.at(-1)!)).toBe(200)
    expect(await booked(orderId)).toEqual([-1190n, 1190n])
  })

  describe('refunds', () => {
    async function paid() {
      const shop = open()
      const { orderId, paymentId } = await shop.checkout()
      shop.server.pay(paymentId)
      expect(await shop.finish(orderId)).toEqual({ status: 'paid' })
      return { shop, orderId, paymentId }
    }

    it('sends the money once, and the order and the ledger agree', async () => {
      const { shop, orderId } = await paid()
      const lines = await lineOf(orderId, 400n)
      expect(await shop.refund(staff, orderId, lines, 'r-1')).toEqual({ kind: 'refunded' })
      expect(await shop.refund(staff, orderId, lines, 'r-1')).toEqual({ kind: 'refunded' })
      expect(await shop.event('refund.created', shop.server.refunds[0]!)).toBe(200)
      expect(shop.server.refunds.map(({ amount }) => amount)).toEqual([400])
      expect([await booked(orderId), (await orderOf(orderId))?.status]).toEqual([[-400n, 1190n], 'partially_refunded'])
    })

    it('needs the permission orders.manage', async () => {
      const { shop, orderId } = await paid()
      await expect(shop.refund({ userId: 'buyer', capabilities: [] }, orderId, await lineOf(orderId, 400n), 'r-1')).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' })
      expect(shop.server.refunds).toEqual([])
    })

    it('waits for a refund that Stripe still works on', async () => {
      const { shop, orderId } = await paid()
      shop.server.refundStatus = 'pending'
      expect(await shop.refund(staff, orderId, await lineOf(orderId, 1190n), 'r-1')).toEqual({ kind: 'pending' })
      expect(await booked(orderId)).toEqual([1190n])
      shop.server.refunds[0]!.status = 'succeeded'
      expect(await shop.event('refund.updated', shop.server.refunds[0]!)).toBe(200)
      expect([await booked(orderId), (await orderOf(orderId))?.status]).toEqual([[-1190n, 1190n], 'refunded'])
    })

    it('books the money back when a refund fails at the bank, and tells a person once', async () => {
      const { shop, orderId } = await paid()
      await shop.refund(staff, orderId, await lineOf(orderId, 1190n), 'r-1')
      const [refund] = shop.server.refunds
      refund!.status = 'failed'
      for (let delivery = 0; delivery < 2; delivery += 1) expect(await shop.event('refund.failed', refund!)).toBe(200)
      expect(await booked(orderId)).toEqual([-1190n, 1190n, 1190n])
      expect(shop.reports.filter((report) => report.includes(refund!.id))).toHaveLength(1)
      expect(shop.reports.at(-1)).toContain('pay them in another way')
      // Nothing is delivered for it, and the refund doesn't count any more.
      expect((await orderOf(orderId))?.status).toBe('paid')
    })

    it('knows a refund from Stripe\'s dashboard, so nobody gets more than they paid', async () => {
      const { shop, orderId, paymentId } = await paid()
      shop.server.refunds.push({ id: 're_dashboard', status: 'succeeded', amount: 900, currency: 'usd', payment_intent: paymentId, metadata: {} })
      await expect(shop.refund(staff, orderId, await lineOf(orderId, 400n), 'r-1')).rejects.toThrow()
      expect(shop.server.calls).not.toContain('refund 400')
      expect(await booked(orderId)).toEqual([-900n, 1190n])
    })
  })

  it('tells a person when a buyer disputes the payment', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.pay(paymentId)
    await shop.finish(orderId)
    expect(await shop.event('charge.dispute.funds_withdrawn', { id: 'dp_1', payment_intent: paymentId })).toBe(200)
    expect(shop.reports.at(-1)).toContain("Stripe's dashboard")
  })

  it('leaves events alone that are about something else', async () => {
    const shop = open()
    expect(await shop.event('payment_intent.succeeded', { id: 'pi_other', amount_received: 500, currency: 'usd', metadata: { chargeKey: 'other' } })).toBe(200)
    expect(await shop.event('customer.created', { id: 'cus_1' })).toBe(200)
    expect(shop.reports).toEqual([])
  })

  it('ends the payment of a call that was cut off before the cart knew it', async () => {
    const shop = open()
    const cart = { ...baseCheckoutInput().cart, id: `cart-${crypto.randomUUID()}` }
    const input = { ...baseCheckoutInput(), cart }
    await pool.query(`CREATE FUNCTION cut_off() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'cut off'; END $$`)
    await pool.query('CREATE TRIGGER cut_off BEFORE UPDATE ON checkout_cart FOR EACH ROW EXECUTE FUNCTION cut_off()')
    await expect(shop.start(input)).rejects.toThrow()
    await pool.query('DROP FUNCTION cut_off CASCADE')
    const first = await shop.start(input)
    expect(first.clientSecret).toBeTruthy()
    await pool.query(`UPDATE checkout_cart SET created_at = created_at - interval '2 minutes'`)
    const second = await shop.start({ ...baseCheckoutInput(), cart })
    expect([(await orderOf(first.orderId))?.status, second.status]).toEqual(['failed', 'charging'])
    expect([...shop.server.intents.values()].map(({ status }) => status)).toEqual(['canceled', 'requires_payment_method'])
  })

  it('lets a cart be paid once from two tabs at the same moment', async () => {
    const shop = open()
    const cart = { ...baseCheckoutInput().cart, id: `cart-${crypto.randomUUID()}` }
    const click = () => shop.start({ ...baseCheckoutInput(), cart })
    const tabs = await Promise.allSettled([click(), click()])
    for (const tab of tabs) if (tab.status === 'rejected') expect(isPaymentUnclearError(tab.reason)).toBe(true)
    const payable = () => [...shop.server.intents.values()].filter(({ status }) => status.startsWith('requires_'))
    expect(payable()).toHaveLength(1)
    const [last] = payable()
    shop.server.pay(last!.id)
    // The next click finds the paid order and makes no other one.
    expect(await click()).toMatchObject({ status: 'paid' })
    expect(shop.server.intents.size).toBeLessThanOrEqual(2)
  })
})
