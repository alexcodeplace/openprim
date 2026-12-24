// Takes whole checkouts through the PayPal adapter, on PostgreSQL, against a PayPal that keeps its orders.
import { eq, like } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { getTableConfig } from 'drizzle-orm/pg-core'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { isChargeFailedError } from '@openprim/billing'
import { type PaypalCaptureResult, PaypalProvider } from '@openprim/billing/paypal'
import type { StripeProvider } from '@openprim/billing/stripe'
import { fulfillOrder, type FulfillmentDbSchema } from '@openprim/commerce-fulfillment'
import { stockReservation } from '@openprim/commerce-inventory'
import { order, orderLine, refundIntent } from '@openprim/commerce-orders'
import { claimOrderRefundDispatch, getOrderFinance, requestOrderRefund } from '@openprim/commerce-orders/finance'
import { executeRefund, resolvePendingRefund } from '@openprim/commerce-orders/returns'
import { fromDrizzle, type Querier, type TransactionalDatabase, withTransactionIdentity } from '@openprim/db'
import { ledgerEntries } from '@openprim/ledger'
import { type AccountsDbSchema, pushAccountsSchema } from '@openprim/ledger/accounts'
import { startPg } from '../pg-harness.js'
import { claimPurchaseCharge, preparePurchase, purchaseSession, recordPurchaseOutcome, recordPurchaseRefundOutcome } from '../purchase.js'
import { attribution, BUYER, deps as purchaseDeps, makePurchaseFixture, type PurchaseFixtureDb, request as purchaseRequest, resetPurchaseFixture } from '../purchase-fixture.test-support.js'
import { settleCheckout } from '../settle.js'
import { startCheckout } from '../start.js'
import { stripeCheckout } from '../stripe/index.js'
import { getCheckoutStatus } from '../status.js'
import { baseCheckoutInput, buildCheckoutDeps, buildDigitalCart, BUYER_ID, countGrantsForOrder, seedDigitalVariant, VARIANT_DIGITAL, VARIANT_STALE } from '../test-fixtures.js'
import { createFakePaymentProvider, fakeFulfillmentPorts } from '../testing/index.js'
import { checkoutPayment, type PaymentsDbSchema, paymentsDbSchema, paypalCheckout, type PaypalCheckoutSetup, pushPaymentsSchema } from './index.js'
import { recordPaypalPurchase } from './purchase.js'

type Json = Record<string, unknown>
type Money = { currency_code: string; value: string }
type PaypalOrder = {
  id: string; status: string; links: Json[]
  purchase_units: Array<{
    amount: Money; custom_id: string; invoice_id: string
    payments?: { captures: Array<{ id: string; status: string; amount: Money }>; refunds: Array<{ id: string; status: string; amount: Money; custom_id?: string }> }
  }>
}

const refusal = (issue: string, status = 422, links: Json[] = []) => Response.json({ name: 'REFUSED', details: [{ issue }], links }, { status })
const page = (id: string) => `https://www.paypal.com/checkoutnow?token=${id}`
const cents = (money: Money) => Math.round(Number(money.value) * 100)

/** Repeats its answer for a request ID it knows, captures an order once, and refunds no more than was paid. */
function fakePaypal(prefix: string) {
  const known = new Map<string, () => Response>()
  const server = {
    orders: new Map<string, PaypalOrder>(),
    bodies: [] as Json[],
    calls: [] as string[],
    captureStatus: 'COMPLETED',
    refundStatus: 'COMPLETED',
    loseAnswers: 0,
    onRead: (_id: string): Response | undefined => undefined,
    refuseCapture: (_order: PaypalOrder): Response | undefined => undefined,
    unit: (id: string) => server.orders.get(id)!.purchase_units[0]!,
    approve(id: string) { Object.assign(server.orders.get(id)!, { status: 'APPROVED', links: [] }) },
    capture(paid: PaypalOrder) {
      const [unit] = paid.purchase_units
      unit!.payments = { captures: [{ id: `CAP${paid.id}`, status: server.captureStatus, amount: unit!.amount }], refunds: [] }
      paid.status = 'COMPLETED'
      return Response.json(paid, { status: 201 })
    },
    /** Somebody sends money back at PayPal's own site. */
    refundByHand(id: string, value: string, status = 'COMPLETED') { refund(`CAP${id}`, { amount: { currency_code: 'USD', value }, custom_id: '' }, status) },
    refuseRefund: (): Response | undefined => undefined,
    /** Request IDs don't live for ever. */
    forgetRequests() { known.clear() },
    /** What went back through the shop, in cents. */
    sentByShop: (id: string) => server.unit(id).payments!.refunds.filter((entry) => entry.custom_id).reduce((sum, entry) => sum + cents(entry.amount), 0),
    sentInAll: (id: string) => server.unit(id).payments!.refunds.reduce((sum, entry) => sum + cents(entry.amount), 0),
    step: <T>(run: () => Promise<T>, _name?: string): Promise<T> => run(),
  }
  const refund = (captureId: string, body: { amount: Money; custom_id: string }, status = server.refundStatus) => {
    const { payments } = server.unit(captureId.replace(/^CAP/, ''))
    const [capture] = payments!.captures
    const refunded = payments!.refunds.reduce((sum, entry) => sum + cents(entry.amount), 0) + cents(body.amount)
    if (refunded > cents(capture!.amount)) return refusal('REFUND_AMOUNT_EXCEEDED')
    const entry = { id: `REF${payments!.refunds.length + 1}${captureId}`, status, ...body }
    payments!.refunds.push(entry)
    capture!.status = refunded === cents(capture!.amount) ? 'REFUNDED' : 'PARTIALLY_REFUNDED'
    return Response.json(entry, { status: 201 })
  }
  const answer = (method: string, path: string, requestId: string, body: string): Response => {
    if (path === '/v1/oauth2/token') return Response.json({ access_token: 'token', expires_in: 3600 })
    if (path.includes('/certs/')) return new Response('-----BEGIN PUBLIC KEY-----\nAA==\n-----END PUBLIC KEY-----')
    server.calls.push(`${method} ${path}`)
    const [, , kind, , id = '', action] = path.split('/')
    if (method === 'GET') {
      if (path.startsWith('/v2/payments/refunds/')) {
        for (const [orderId, { purchase_units: [unit] }] of server.orders) {
          const made = unit?.payments?.refunds.find((entry) => entry.id === id)
          if (made) return Response.json({ ...made, links: [{ rel: 'up', href: `https://api-m.paypal.com/v2/payments/captures/CAP${orderId}` }] })
        }
        return refusal('INVALID_RESOURCE_ID', 404)
      }
      if (kind === 'payments') return Response.json({ ...server.unit(id.replace(/^CAP/, '')).payments!.captures[0], supplementary_data: { related_ids: { order_id: id.replace(/^CAP/, '') } } })
      const read = server.orders.get(id)
      return server.onRead(id) ?? (read ? Response.json(read) : refusal('INVALID_RESOURCE_ID', 404))
    }
    const repeated = known.get(requestId)
    if (repeated) return repeated()
    let first: Response
    if (path === '/v2/checkout/orders') {
      const newId = `${prefix}${server.orders.size + 1}`
      server.bodies.push(JSON.parse(body))
      const created: PaypalOrder = { id: newId, status: 'PAYER_ACTION_REQUIRED', links: [{ rel: 'payer-action', href: page(newId) }], ...JSON.parse(body) }
      server.orders.set(newId, created)
      first = Response.json(created)
    } else if (action === 'refund') {
      const refused = server.refuseRefund()
      if (refused) return refused
      first = refund(id, JSON.parse(body))
    } else {
      const asked = server.orders.get(id)!
      first = server.refuseCapture(asked) ?? (asked.purchase_units[0]!.payments ? refusal('ORDER_ALREADY_CAPTURED') : server.capture(asked))
    }
    known.set(requestId, () => first.clone())
    return first.clone()
  }
  const fetcher = (input: RequestInfo | URL, init?: RequestInit) => server.step(async () => {
    const { pathname } = new URL(String(input))
    const response = answer(init?.method ?? 'GET', pathname, new Headers(init?.headers).get('paypal-request-id') ?? '', String(init?.body ?? ''))
    if (server.loseAnswers > 0 && init?.method === 'POST' && pathname !== '/v1/oauth2/token') {
      server.loseAnswers -= 1
      throw new TypeError('fetch failed')
    }
    return response
  }, `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)
  return { server, paypal: new PaypalProvider({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher as typeof fetch }) }
}


type Db = TransactionalDatabase<PaymentsDbSchema>
const staff = { userId: 'staff-1', capabilities: ['orders.read', 'orders.manage'] }

describe('a checkout paid with PayPal', () => {
  let db: Db
  let pool: pg.Pool
  let stop: (() => Promise<void>) | undefined
  let shops = 0

  beforeAll(async () => {
    const started = await startPg()
    db = started.db as unknown as Db
    pool = started.pool
    stop = started.stop
    await expect(pushPaymentsSchema(db)).rejects.toMatchObject({ code: 'CHECKOUT_MIGRATE', message: expect.stringContaining('ledger_entries') })
    await pushAccountsSchema(db as unknown as Querier<AccountsDbSchema>)
    await pushPaymentsSchema(db)
    await pushPaymentsSchema(db)
    await seedDigitalVariant(db, { variantId: VARIANT_DIGITAL, amount: 1000n })
    await seedDigitalVariant(db, { variantId: VARIANT_STALE, amount: 500n })
  }, 120_000)
  afterAll(async () => { await stop?.() }, 30_000)
  beforeEach(async () => {
    // The timer looks at every open order, so earlier tests must not leave any.
    await pool.query('UPDATE checkout_payment SET done = true')
    await pool.query(`UPDATE refund_intent SET status = 'failed' WHERE status = 'pending'`)
    // The signature of a webhook has its own tests.
    vi.spyOn(crypto.subtle, 'importKey').mockResolvedValue({} as CryptoKey)
    vi.spyOn(crypto.subtle, 'verify').mockResolvedValue(true)
  })
  afterEach(() => { vi.restoreAllMocks() })

  function open() {
    shops += 1
    const { server, paypal } = fakePaypal(`SHOP${shops}X`)
    const ports = fakeFulfillmentPorts({ db: db as unknown as TransactionalDatabase<FulfillmentDbSchema> })
    const reports: string[] = []
    /** The same shop, on another database handle: another server process. */
    const on = (database: Db, over: Partial<Pick<PaypalCheckoutSetup, 'deliver' | 'report' | 'onSettle' | 'onFail'>> = {}) => paypalCheckout({
      db: database, payments: paypal, deliver: (paid) => fulfillOrder(ports, paid, { automatic: true }),
      returnUrl: 'https://shop.example/paypal/return?lang=en', cancelUrl: 'https://shop.example/cart', report: (message) => { reports.push(message) }, ...over,
    })
    const shop = on(db)
    let events = 0
    return {
      ...shop, on, server, paypal, ports, reports,
      /** Checks a cart out and returns the order with PayPal's ID for it. */
      checkout: async (input = baseCheckoutInput()) => {
        const { orderId, clientSecret } = await shop.start(input)
        const [saved] = await db.select().from(checkoutPayment).where(eq(checkoutPayment.orderId, orderId))
        expect(clientSecret).toBe(page(saved!.paymentId!))
        return { orderId, paymentId: saved!.paymentId! }
      },
      event: async (event_type: string, resource: Json, id = `WH-${shops}-${events += 1}`) => {
        const headers = {
          'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api-m.paypal.com/v1/notifications/certs/CERT-1',
          'paypal-transmission-id': 't-1', 'paypal-transmission-sig': 'c2ln', 'paypal-transmission-time': new Date().toISOString(),
        }
        const body = JSON.stringify({ id, event_type, resource })
        return (await shop.webhook(new Request('https://shop.example/webhooks/paypal', { method: 'POST', headers, body }))).status
      },
    }
  }
  type Shop = ReturnType<typeof open>
  const captureOf = (id: string) => ({ id: `CAP${id}`, supplementary_data: { related_ids: { order_id: id } } })
  /** The refund that PayPal made last, as its event has it. */
  const refundOf = (shop: Shop, id: string) => ({ id: 'REF', ...shop.server.unit(id).payments!.refunds.at(-1), links: [{ rel: 'self', href: 'https://api-m.paypal.com/v2/payments/refunds/REF' }, { rel: 'up', href: `https://api-m.paypal.com/v2/payments/captures/CAP${id}` }] })
  const status = async (orderId: string) => (await db.select().from(order).where(eq(order.id, orderId)))[0]?.status
  const row = async (orderId: string) => (await db.select().from(checkoutPayment).where(eq(checkoutPayment.orderId, orderId)))[0]!
  const lines = async (orderId: string) => (await db.select().from(orderLine).where(eq(orderLine.orderId, orderId))).sort((a, b) => Number(b.lineTotal - a.lineTotal))
  const all = async (orderId: string, amount: bigint) => [{ orderLineId: (await lines(orderId))[0]!.id, qty: 1, amount }]
  /** What the ledger has for the order. */
  const booked = async (orderId: string) => (await db.select().from(ledgerEntries).where(like(ledgerEntries.reason, `%${orderId}%`)))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || Number(b.delta - a.delta)).map((entry) => entry.delta)
  /** Lets time pass for an order and its open refunds. */
  const wait = async (orderId: string, time: string) => {
    await pool.query('UPDATE checkout_payment SET created_at = created_at - $2::interval, checked_at = checked_at - $2::interval WHERE order_id = $1', [orderId, time])
    await pool.query(`UPDATE refund_intent SET created_at = created_at - $2::interval WHERE order_id = $1 AND status = 'pending'`, [orderId, time])
  }
  const paid = async (shop: Shop, input = baseCheckoutInput()) => {
    const made = await shop.checkout(input)
    shop.server.approve(made.paymentId)
    expect(await shop.finish(made.orderId)).toEqual({ status: 'paid' })
    return made
  }

  it('tells the shop once that an order is paid or failed, in the same transaction', async () => {
    const shop = open()
    // The transaction is over when the test looks, so it keeps only what it was told about the order.
    const told: string[] = []
    const other = shop.on(db, {
      onSettle: async (_tx, { id, status: now }) => { told.push(`onSettle ${id} ${now}`) },
      onFail: async (_tx, { id, status: now }) => { told.push(`onFail ${id} ${now}`) },
    })
    const [first, second] = [await shop.checkout(), await shop.checkout()]
    shop.server.approve(first.paymentId)
    await Promise.all([other.finish(first.orderId), other.finish(first.orderId)])
    await wait(second.orderId, '25 hours')
    await other.finishOpen()
    await other.finish(second.orderId)
    expect([await status(first.orderId), await status(second.orderId)]).toEqual(['paid', 'failed'])
    expect(told).toEqual([`onSettle ${first.orderId} paid`, `onFail ${second.orderId} failed`])
  })

  it('makes the table and the indexes that its schema declares', async () => {
    const { columns, indexes } = getTableConfig(checkoutPayment)
    const made = await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'checkout_payment'`)
    const keys = await pool.query(`SELECT indexname FROM pg_indexes WHERE tablename = 'checkout_payment' AND indexname NOT LIKE '%_pkey'`)
    expect(made.rows.map((each) => each.column_name).sort()).toEqual(columns.map((column) => column.name).sort())
    expect(keys.rows.map((each) => each.indexname).sort()).toEqual(indexes.map((index) => index.config.name).sort())
  })

  it('goes from the cart to the delivered order', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    expect(shop.server.bodies).toMatchObject([{
      intent: 'CAPTURE',
      purchase_units: [{ custom_id: `charge:${orderId}`, amount: { currency_code: 'USD', value: '11.90' } }],
      payment_source: { paypal: { experience_context: { return_url: `https://shop.example/paypal/return?lang=en&order=${orderId}`, cancel_url: 'https://shop.example/cart' } } },
    }])
    await expect(getCheckoutStatus(buildCheckoutDeps(db), orderId, { userId: BUYER_ID })).resolves.toEqual({ status: 'charging', clientSecret: page(paymentId) })
    expect(await shop.finish(orderId)).toEqual({ status: 'charging', clientSecret: page(paymentId) })

    shop.server.approve(paymentId)
    expect(await shop.finish(orderId)).toEqual({ status: 'paid' })
    expect(await shop.event('CHECKOUT.ORDER.APPROVED', { id: paymentId })).toBe(200)
    expect(await shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf(paymentId))).toBe(200)
    await wait(orderId, '1 hour')
    expect(await shop.finishOpen()).toBe(0)
    expect([await booked(orderId), await countGrantsForOrder(db, orderId), shop.reports]).toEqual([[1190n], 1, []])
  })

  it('knows no other orders', async () => {
    const shop = open()
    expect([await shop.finish('nonsense'), await shop.finish(crypto.randomUUID())]).toEqual([null, null])
    expect(await shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf('SOMETHING'))).toBe(200)
    await expect(shop.refund(staff, crypto.randomUUID(), [], 'x')).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' })
    await expect(shop.refund(staff, 'nonsense', [], 'x')).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' })
    expect(shop.server.calls).toEqual([])
  })

  it('gives the same approval page when the buyer checks the same cart out again', async () => {
    const shop = open()
    const input = baseCheckoutInput()
    expect(await shop.checkout(input)).toEqual(await shop.checkout(input))
    expect(shop.server.orders.size).toBe(1)
  })

  it('takes the approved payment of the first order when the buyer checks the cart out again in another tab', async () => {
    const shop = open()
    const cart = { ...baseCheckoutInput().cart, id: `cart-${crypto.randomUUID()}` }
    const { orderId, paymentId } = await shop.checkout({ ...baseCheckoutInput(), cart })
    shop.server.approve(paymentId)
    expect(await shop.start({ ...baseCheckoutInput(), cart })).toEqual({ orderId, status: 'paid' })
    expect([shop.server.orders.size, await booked(orderId)]).toEqual([1, [1190n]])
  })

  /** PayPal and Stripe in one shop. Each gets its database from `handle`. */
  function both(handle: () => Db, cardHandle = handle) {
    const shop = open()
    const intents = new Map<string, string>()
    const readCharge = async (ref: { providerRef: string }) => ({ ...ref, kind: intents.get(ref.providerRef), clientSecret: 'secret' })
    const failed: string[] = []
    const paypal = shop.on(handle(), { onFail: async (_tx, { id }) => { failed.push(`paypal ${id}`) } })
    const card = stripeCheckout({
      db: cardHandle(), deliver: async () => {}, onFail: async (_tx, { id }) => { failed.push(`stripe ${id}`) }, report: (message) => { shop.reports.push(message) },
      payments: {
        readCharge,
        charge: async ({ chargeKey }: { chargeKey: string }) => {
          const providerRef = `pi_both${shops}x${intents.size + 1}`
          intents.set(providerRef, 'requires_client_action')
          return { kind: 'requires_client_action', chargeKey, providerRef, clientSecret: 'secret' }
        },
        cancelCharge: async (ref: { providerRef: string }) => {
          if (intents.get(ref.providerRef) === 'requires_client_action') intents.set(ref.providerRef, 'cancelled')
          return readCharge(ref)
        },
      } as unknown as StripeProvider,
    })
    const cart = { ...baseCheckoutInput().cart, id: `cart-${crypto.randomUUID()}` }
    return { shop, paypal, card, intents, failed, click: () => ({ ...baseCheckoutInput(), cart }) }
  }
  /** What an app has that made its Drizzle client itself. */
  const ownClient = () => drizzle(pool, { schema: paymentsDbSchema })

  it.each([['the same db', false], ['fromDrizzle(db) in each call', true]])('has one open payment per cart when the buyer changes between PayPal and Stripe, with %s', async (_name, inline) => {
    const client = ownClient()
    const { shop, paypal, card, intents, failed, click } = both(() => inline ? fromDrizzle(client) as unknown as Db : db)

    const first = await paypal.start(click())
    const second = await card.start(click())
    expect([await status(first.orderId), second.status, second.clientSecret]).toEqual(['failed', 'charging', 'secret'])
    const third = await paypal.start(click())
    expect([await status(second.orderId), [...intents.values()]]).toEqual(['failed', ['cancelled']])
    // Each order was held by its own checkout, and is given back there.
    expect(failed).toEqual([`paypal ${first.orderId}`, `stripe ${second.orderId}`])
    // The buyer has approved it at PayPal, so that order counts, and Stripe gets no payment.
    shop.server.approve((await row(third.orderId)).paymentId!)
    expect(await card.start(click())).toEqual({ orderId: third.orderId, status: 'paid' })
    expect([await booked(third.orderId), intents.size]).toEqual([[1190n], 1])
  })

  it('gives the order that was paid at Stripe when the buyer then picks PayPal', async () => {
    const { shop, paypal, card, intents, failed, click } = both(() => db)
    const { orderId } = await card.start(click())
    intents.set((await row(orderId)).paymentId!, 'settled')
    expect(await paypal.start(click())).toEqual({ orderId, status: 'paid' })
    expect([await booked(orderId), shop.server.orders.size, failed]).toEqual([[1190n], 0, []])
  })

  it('says that the other checkout is missing on this server, and leaves the open order as it is', async () => {
    const elsewhere = ownClient()
    const { paypal, card, intents, click } = both(() => db, () => fromDrizzle(elsewhere) as unknown as Db)
    const { orderId } = await paypal.start(click())
    await expect(card.start(click())).rejects.toMatchObject({ code: 'CHECKOUT_SETUP', message: expect.stringContaining('paypal') })
    expect([await status(orderId), intents.size]).toEqual(['charging', 0])
  })

  it('is finished by the webhook when the buyer closes the tab, also when PayPal holds the payment first', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.captureStatus = 'PENDING'
    shop.server.approve(paymentId)
    expect(await shop.event('CHECKOUT.ORDER.APPROVED', { id: paymentId })).toBe(200)
    expect(await status(orderId)).toBe('charging')
    shop.server.unit(paymentId).payments!.captures[0]!.status = 'COMPLETED'
    expect(await shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf(paymentId))).toBe(200)
    expect([await status(orderId), await booked(orderId)]).toEqual(['paid', [1190n]])
  })

  it('is paid and delivered once when the page, the webhook and the timer come at the same time', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.approve(paymentId)
    await wait(orderId, '10 minutes')
    await Promise.all([
      ...Array.from({ length: 4 }, () => shop.finish(orderId)),
      ...Array.from({ length: 4 }, () => shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf(paymentId))),
      ...Array.from({ length: 3 }, () => shop.finishOpen()),
    ])
    expect([await status(orderId), await booked(orderId), await countGrantsForOrder(db, orderId)]).toEqual(['paid', [1190n], 1])
  })

  it('is refunded in part and then completely, each refund once', async () => {
    const shop = open()
    const { orderId, paymentId } = await paid(shop)
    const part = await all(orderId, 190n)
    expect(await Promise.all([shop.refund(staff, orderId, part, 'part'), shop.refund(staff, orderId, part, 'part')])).toEqual([{ kind: 'refunded' }, { kind: 'refunded' }])
    expect(await shop.refund(staff, orderId, part, 'part')).toEqual({ kind: 'refunded' })
    expect(await status(orderId)).toBe('partially_refunded')
    await expect(shop.refund(staff, orderId, await all(orderId, 1001n), 'too much')).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_PAID' })
    expect(await shop.refund(staff, orderId, await all(orderId, 1000n), 'rest')).toEqual({ kind: 'refunded' })
    expect(await shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf(paymentId))).toBe(200)
    expect([await status(orderId), await booked(orderId), shop.server.sentInAll(paymentId), shop.reports]).toEqual(['refunded', [1190n, -190n, -1000n], 1190, []])
  })

  it('is given up after a day without an approval, and takes no money later', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    await wait(orderId, '3 hours')
    await shop.finishOpen()
    expect(await status(orderId)).toBe('charging')
    await wait(orderId, '22 hours')
    await shop.finishOpen()
    expect(await status(orderId)).toBe('failed')
    shop.server.approve(paymentId)
    expect(await shop.event('CHECKOUT.ORDER.APPROVED', { id: paymentId })).toBe(200)
    expect(shop.server.calls.filter((call) => call.endsWith('/capture'))).toEqual([])
    expect(await booked(orderId)).toEqual([])
  })

  it('is taken by the timer when nobody came back, whatever happens to the orders before it', async () => {
    const shop = open()
    const [gone, unclear, approved] = [await shop.checkout(), await shop.checkout(), await shop.checkout()]
    shop.server.orders.delete(gone.paymentId)
    shop.server.approve(unclear.paymentId)
    shop.server.approve(approved.paymentId)
    shop.server.refuseCapture = (asked) => asked.id === unclear.paymentId ? refusal('DUPLICATE_INVOICE_ID') : undefined
    for (const { orderId } of [gone, unclear, approved]) await wait(orderId, '10 minutes')
    expect(await shop.finishOpen()).toBe(3)
    await wait(unclear.orderId, '10 minutes')
    expect(await shop.finishOpen()).toBe(1)
    expect([await status(gone.orderId), await status(unclear.orderId), await status(approved.orderId)]).toEqual(['failed', 'charging', 'paid'])
    expect(shop.reports).toEqual([expect.stringContaining(`Order ${unclear.orderId} could not be checked at PayPal`)])
    expect((await row(unclear.orderId)).note).toBe(shop.reports[0])
  })

  it('looks at the order first that waited longest, and two timers take different ones', async () => {
    const shop = open()
    const made = [await shop.checkout(), await shop.checkout(), await shop.checkout(), await shop.checkout()]
    for (const [index, { orderId, paymentId }] of made.entries()) {
      shop.server.approve(paymentId)
      await wait(orderId, `${10 + index} minutes`)
    }
    expect(await shop.finishOpen({ limit: 1 })).toBe(1)
    expect(await Promise.all(made.map(({ orderId }) => status(orderId)))).toEqual(['charging', 'charging', 'charging', 'paid'])
    expect(await Promise.all([shop.finishOpen({ limit: 2 }), shop.finishOpen({ limit: 2 })]).then(([a, b]) => a! + b!)).toBe(3)
    expect(await Promise.all(made.map(({ orderId }) => status(orderId)))).toEqual(['paid', 'paid', 'paid', 'paid'])
    expect(shop.server.calls.filter((call) => call.endsWith('/capture'))).toHaveLength(4)
  })

  it('goes on with the other orders when a delivery hangs and its run never ends', async () => {
    const shop = open()
    const made = [await shop.checkout(), await shop.checkout(), await shop.checkout()]
    for (const [index, { orderId, paymentId }] of made.entries()) {
      shop.server.approve(paymentId)
      await wait(orderId, `${20 - index} minutes`)
    }
    let hangs = () => {}
    const hanging = new Promise<void>((resolve) => { hangs = resolve })
    void shop.on(db, { deliver: () => { hangs(); return new Promise(() => {}) } }).finishOpen()
    await hanging
    expect(await Promise.all(made.map(({ orderId }) => status(orderId)))).toEqual(['paid', 'charging', 'charging'])
    expect(await shop.finishOpen()).toBe(2)
    expect(await Promise.all(made.map(({ orderId }) => status(orderId)))).toEqual(['paid', 'paid', 'paid'])
    await wait(made[0]!.orderId, '5 minutes')
    expect([await shop.finishOpen(), await countGrantsForOrder(db, made[0]!.orderId)]).toEqual([1, 1])
  })

  it('gets to the paid orders when unpaid ones come first and each run is cut off after a few steps', async () => {
    const shop = open()
    const made = []
    for (let index = 0; index < 8; index += 1) {
      made.push(await shop.checkout())
      await wait(made[index]!.orderId, `${40 - index} minutes`)
    }
    const approved = made.slice(-2)
    for (const { paymentId } of approved) shop.server.approve(paymentId)
    const states = () => Promise.all(approved.map(({ orderId }) => status(orderId)))
    let runs = 0
    for (; runs < 12 && (await states()).includes('charging'); runs += 1) {
      const { database, end } = processThatStops(shop.server, { at: 60 })
      await shop.on(database).finishOpen().catch(() => {})
      await end()
      for (const { orderId } of made) await wait(orderId, '5 minutes')
    }
    expect([await states(), runs > 1]).toEqual([['paid', 'paid'], true])
    expect(await shop.finishOpen()).toBeGreaterThan(5)
    expect(await Promise.all(approved.map(({ orderId }) => countGrantsForOrder(db, orderId)))).toEqual([1, 1])
  })

  it.each([
    ['throws', () => { throw new Error('mail is down') }],
    ['fails later', async () => { throw new Error('mail is down') }],
  ])('goes on when your report %s, and says it on the console', async (_name, report: () => void | Promise<void>) => {
    const shop = open()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = shop.on(db, { report })
    const [first, second] = [await shop.checkout(), await shop.checkout()]
    for (const { orderId, paymentId } of [first, second]) {
      shop.server.approve(paymentId)
      await wait(orderId, '10 minutes')
    }
    shop.server.onRead = (id) => id === first.paymentId ? new Response('', { status: 503 }) : undefined
    expect(await broken.finish(first.orderId)).toEqual({ status: 'charging' })
    expect(said).toHaveBeenCalledWith(expect.stringContaining(`Order ${first.orderId} could not be checked`), expect.objectContaining({ message: 'mail is down' }))
    expect(await broken.finishOpen()).toBe(2)
    expect([await status(second.orderId), (await row(first.orderId)).note]).toEqual(['paid', expect.stringContaining('could not be checked')])

    await broken.finish(second.orderId)
    shop.server.refundByHand(second.paymentId, '1.90')
    expect(await broken.refund(staff, second.orderId, await all(second.orderId, 190n), 'one')).toEqual({ kind: 'refunded' })
  })

  it('is paid in another way after a declined card', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.approve(paymentId)
    shop.server.refuseCapture = () => refusal('INSTRUMENT_DECLINED', 422, [{ rel: 'redirect', href: page(paymentId) }])
    expect(await shop.finish(orderId)).toEqual({ status: 'charging', clientSecret: page(paymentId) })
    shop.server.refuseCapture = () => undefined
    expect(await shop.finish(orderId)).toEqual({ status: 'paid' })
  })

  it('fails when PayPal refuses for good, and the buyer can check out again', async () => {
    const shop = open()
    const first = await shop.checkout()
    shop.server.approve(first.paymentId)
    shop.server.refuseCapture = (asked) => asked.id === first.paymentId ? refusal('PAYER_CANNOT_PAY') : undefined
    expect(await shop.finish(first.orderId)).toEqual({ status: 'failed' })
    const second = await paid(shop)
    expect([await booked(first.orderId), await booked(second.orderId)]).toEqual([[], [1190n]])
  })

  it('gives the approval page at the next try after PayPal did not answer', async () => {
    const shop = open()
    const input = baseCheckoutInput()
    shop.server.loseAnswers = 2
    await expect(shop.start(input)).rejects.toThrow('payment failed')
    const { orderId, clientSecret } = await shop.start(input)
    const [paymentId] = [...shop.server.orders.keys()]
    expect([clientSecret, shop.server.orders.size]).toEqual([page(paymentId!), 1])
    shop.server.approve(paymentId!)
    expect(await shop.start(input)).toEqual({ orderId, status: 'paid' })
  })

  it('is given up after a day when PayPal never answered', async () => {
    const shop = open()
    shop.server.loseAnswers = 2
    await expect(shop.start(baseCheckoutInput())).rejects.toThrow('payment failed')
    const [made] = await db.select().from(checkoutPayment).where(eq(checkoutPayment.done, false))
    await wait(made!.orderId, '25 hours')
    await shop.finishOpen()
    expect([await status(made!.orderId), made!.paymentId]).toEqual(['failed', null])
  })

  it.each([['charging', 'paid', 1], ['failed', 'failed', 0]] as const)('has PayPal send the event again while its order does not show the money of a %s order yet', async (before, then, grants) => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.approve(paymentId)
    const stale = structuredClone(shop.server.orders.get(paymentId)!)
    shop.server.capture(shop.server.orders.get(paymentId)!)
    await db.update(order).set({ status: before }).where(eq(order.id, orderId))
    shop.server.onRead = () => Response.json(stale)
    expect(await shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf(paymentId), `WH-again-${before}`)).toBe(500)
    expect([await status(orderId), await booked(orderId)]).toEqual([before, []])
    shop.server.onRead = () => undefined
    expect(await shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf(paymentId), `WH-again-${before}`)).toBe(200)
    expect([await status(orderId), await booked(orderId), await countGrantsForOrder(db, orderId)]).toEqual([then, [1190n], grants])
  })

  it('books money that comes for a failed order, says so once, and books it when it goes back', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.approve(paymentId)
    shop.server.refuseCapture = (asked) => { shop.server.capture(asked); return refusal('TRANSACTION_REFUSED') }
    expect(await shop.finish(orderId)).toEqual({ status: 'failed' })
    expect(await shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf(paymentId))).toBe(200)
    expect(await shop.finish(orderId)).toEqual({ status: 'failed' })
    expect([await booked(orderId), await countGrantsForOrder(db, orderId)]).toEqual([[1190n], 0])
    expect(shop.reports).toEqual([expect.stringContaining(`Order ${orderId} failed, but PayPal has 11.90 USD for it`)])
    shop.server.refundByHand(paymentId, '1.90')
    expect(await shop.event('PAYMENT.CAPTURE.REFUNDED', refundOf(shop, paymentId))).toBe(200)
    expect([await booked(orderId), shop.reports[1]]).toEqual([[1190n, -190n], expect.stringContaining('PayPal has 10.00 USD for it')])
    shop.server.refundByHand(paymentId, '10.00')
    await Promise.all([shop.finish(orderId), shop.finish(orderId), shop.event('PAYMENT.CAPTURE.REFUNDED', refundOf(shop, paymentId))])
    expect([await booked(orderId), await status(orderId), (await row(orderId)).note, shop.reports.length]).toEqual([[1190n, -190n, -1000n], 'failed', null, 2])
  })

  it('is delivered by the timer when the delivery failed, and then left alone', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.approve(paymentId)
    shop.ports.setResolveBlobKey(async () => '')
    expect(await shop.finish(orderId)).toEqual({ status: 'paid' })
    expect(await shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf(paymentId))).toBe(500)
    expect(shop.reports).toEqual([expect.stringContaining(`Order ${orderId} is paid, but its delivery failed`)])
    shop.ports.setResolveBlobKey(async (line) => `blob:${line.id}`)
    await wait(orderId, '10 minutes')
    expect(await shop.finishOpen()).toBe(1)
    expect([await countGrantsForOrder(db, orderId), await row(orderId)]).toEqual([1, expect.objectContaining({ delivered: true, done: true, note: null })])
    await wait(orderId, '10 minutes')
    expect(await shop.finishOpen()).toBe(0)
  })

  it('leaves an order alone that is paid in another way', async () => {
    const shop = open()
    const deps = buildCheckoutDeps(db, { provider: createFakePaymentProvider({ kind: 'requires_client_action', clientSecret: 'pi_secret', providerRef: 'pi_1' }) })
    const { orderId } = await startCheckout(deps, baseCheckoutInput())
    await pool.query(`UPDATE "order" SET created_at = now() - interval '3 days', updated_at = now() - interval '3 days' WHERE id = $1`, [orderId])
    expect([await shop.finishOpen(), await shop.finish(orderId), await status(orderId)]).toEqual([0, null, 'charging'])
    await expect(settleCheckout(deps, orderId, 'pi_1', 1190, 'USD')).resolves.toMatchObject({ status: 'paid' })
  })

  it('refuses a checkout that was started with another provider, and never touches its order', async () => {
    const shop = open()
    const input = baseCheckoutInput()
    const deps = buildCheckoutDeps(db, { provider: createFakePaymentProvider({ kind: 'requires_client_action', clientSecret: 'pi_secret', providerRef: 'pi_1' }) })
    const { orderId } = await startCheckout(deps, input)
    await expect(shop.start(input)).rejects.toMatchObject({ code: 'CHECKOUT_REQUEST_CONFLICT' })
    await pool.query(`UPDATE "order" SET created_at = now() - interval '3 days' WHERE id = $1`, [orderId])
    expect([await shop.finishOpen(), await row(orderId), await status(orderId), shop.server.calls]).toEqual([0, undefined, 'charging', []])
  })

  it('tells PayPal to repeat an event while it cannot be checked, and forgets the note after that', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.approve(paymentId)
    shop.server.onRead = () => new Response('', { status: 503 })
    expect(await shop.event('CHECKOUT.ORDER.APPROVED', { id: paymentId })).toBe(500)
    expect((await row(orderId)).note).toContain('could not be checked at PayPal')
    shop.server.onRead = () => undefined
    expect(await shop.event('CHECKOUT.ORDER.APPROVED', { id: paymentId })).toBe(200)
    expect([await status(orderId), (await row(orderId)).note, shop.reports.length]).toEqual(['paid', null, 1])
  })

  it('refunds only for a user with orders.manage, and tells anyone else nothing', async () => {
    const shop = open()
    const { orderId, paymentId } = await paid(shop)
    const part = await all(orderId, 190n)
    const calls = shop.server.calls.length
    for (const capabilities of [[], ['orders.read'], new Set(['orders.read']), 'orders.manage']) {
      await expect(shop.refund({ userId: BUYER_ID, capabilities }, orderId, part, 'one')).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' })
    }
    expect([shop.server.calls.length, await booked(orderId)]).toEqual([calls, [1190n]])
    expect(await shop.refund({ userId: 'staff-1', capabilities: new Set(['orders.manage']) }, orderId, part, 'one')).toEqual({ kind: 'refunded' })
    expect(shop.server.sentInAll(paymentId)).toBe(190)
  })

  it('saves who asked for a refund first, and refuses a user or a refund without an ID', async () => {
    const shop = open()
    const { orderId, paymentId } = await paid(shop)
    const part = await all(orderId, 190n)
    const calls = shop.server.calls.length
    for (const userId of ['', '  ', undefined as unknown as string]) {
      await expect(shop.refund({ ...staff, userId }, orderId, part, 'one')).rejects.toMatchObject({ code: 'ORDER_VALIDATION', field: 'userId' })
    }
    for (const id of ['', '  ', undefined as unknown as string]) {
      await expect(shop.refund(staff, orderId, part, id)).rejects.toMatchObject({ code: 'ORDER_VALIDATION', field: 'operationId' })
    }
    expect([shop.server.calls.length, (await row(orderId)).refundedBy]).toEqual([calls, {}])

    await shop.refund(staff, orderId, part, 'one')
    await shop.refund({ ...staff, userId: 'staff-2' }, orderId, part, 'one')
    await shop.refund({ ...staff, userId: 'staff-2' }, orderId, part, 'two')
    expect([(await row(orderId)).refundedBy, shop.server.sentInAll(paymentId)]).toEqual([{ one: 'staff-1', two: 'staff-2' }, 380])
    await expect(shop.refund(staff, orderId, await all(orderId, 1190n), 'three')).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_PAID' })
    await shop.refund({ ...staff, userId: 'staff-2' }, orderId, part, 'three')
    expect((await row(orderId)).refundedBy).toMatchObject({ three: 'staff-2' })
  })

  it('knows an order ID in capital letters', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.approve(paymentId)
    expect(await shop.finish(orderId.toUpperCase())).toEqual({ status: 'paid' })
    expect(await shop.refund(staff, orderId.toUpperCase(), await all(orderId, 190n), 'one')).toEqual({ kind: 'refunded' })
    expect([await booked(orderId), (await row(orderId)).note, shop.reports]).toEqual([[1190n, -190n], null, []])
  })

  it('leaves orders of another provider in the same table alone', async () => {
    const shop = open()
    const { orderId, paymentId } = await shop.checkout()
    shop.server.approve(paymentId)
    await pool.query(`UPDATE checkout_payment SET provider = 'stripe' WHERE order_id = $1`, [orderId])
    await wait(orderId, '25 hours')
    expect([await shop.finishOpen(), await shop.finish(orderId), await shop.event('CHECKOUT.ORDER.APPROVED', { id: paymentId })]).toEqual([0, null, 200])
    await expect(shop.refund(staff, orderId, await all(orderId, 190n), 'one')).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' })
    expect([await status(orderId), await booked(orderId)]).toEqual(['charging', []])
  })

  it('books no payment that is not from this checkout', async () => {
    const shop = open()
    const sale = `SALE${crypto.randomUUID()}`
    vi.spyOn(shop.paypal, 'parseWebhook').mockResolvedValue({ eventId: 'WH-sale', kind: 'settlement', chargeKey: sale, providerRef: sale, amount: 500, currency: 'USD' })
    expect(await shop.event('PAYMENT.SALE.COMPLETED', { id: sale })).toBe(200)
    expect(await booked(sale)).toEqual([])
  })

  it('delivers the item that was not refunded', async () => {
    const shop = open()
    const cart = buildDigitalCart(VARIANT_DIGITAL, 1000n)
    const second = { ...cart.lines[0]!, lineId: 'line-2', variantId: VARIANT_STALE, price: { ...cart.lines[0]!.price, amount: 500n } }
    const { orderId, paymentId } = await shop.checkout({ ...baseCheckoutInput(), cart: { ...cart, subtotal: 1500n, lines: [cart.lines[0]!, second] } })
    shop.server.approve(paymentId)
    shop.ports.setResolveBlobKey(async () => '')
    await shop.finish(orderId)
    expect(await countGrantsForOrder(db, orderId)).toBe(0)
    await shop.refund(staff, orderId, await all(orderId, 1190n), 'first item')
    shop.ports.setResolveBlobKey(async (line) => `blob:${line.id}`)
    await wait(orderId, '10 minutes')
    await shop.finishOpen()
    const granted = await pool.query('SELECT item_id FROM access_grant WHERE order_id = $1', [orderId])
    expect([granted.rows, await status(orderId), (await row(orderId)).done]).toEqual([[{ item_id: VARIANT_STALE }], 'partially_refunded', true])
  })

  describe('money that goes back at PayPal and not through the shop', () => {
    it('is booked by its event, and the shop can refund the rest', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      shop.server.refundByHand(paymentId, '1.90')
      await Promise.all([1, 2, 3].map(() => shop.event('PAYMENT.CAPTURE.REFUNDED', refundOf(shop, paymentId))))
      expect([await status(orderId), await booked(orderId)]).toEqual(['partially_refunded', [1190n, -190n]])
      expect(shop.reports).toEqual([expect.stringContaining(`1.90 USD of order ${orderId} went back at PayPal`)])
      await expect(shop.refund(staff, orderId, await all(orderId, 1190n), 'all')).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_PAID' })
      expect(await shop.refund(staff, orderId, await all(orderId, 1000n), 'rest')).toEqual({ kind: 'refunded' })
      expect([await status(orderId), await booked(orderId), shop.server.sentByShop(paymentId), shop.server.sentInAll(paymentId)]).toEqual(['refunded', [1190n, -190n, -1000n], 1000, 1190])
    })

    it('is booked as PayPal has it, and the event only says which refund it is', async () => {
      const shop = open()
      const [first, second] = [await paid(shop), await paid(shop)]
      shop.server.refundByHand(first.paymentId, '1.90')
      const event = {
        ...refundOf(shop, first.paymentId), amount: { currency_code: 'USD', value: '11.90' },
        links: [{ rel: 'up', href: `https://api-m.paypal.com/v2/payments/captures/CAP${second.paymentId}` }],
      }
      expect(await shop.event('PAYMENT.CAPTURE.REFUNDED', event)).toBe(200)
      expect(await shop.event('PAYMENT.CAPTURE.REFUNDED', { ...event, id: 'REFUNKNOWN' })).toBe(500)
      expect([await booked(first.orderId), await booked(second.orderId), await status(second.orderId)]).toEqual([[1190n, -190n], [1190n], 'paid'])
    })

    it('is booked once from its event when the order does not list it yet', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      const stale = structuredClone(shop.server.orders.get(paymentId)!)
      shop.server.refundByHand(paymentId, '1.90')
      shop.server.onRead = () => Response.json(stale)
      expect(await shop.event('PAYMENT.CAPTURE.REFUNDED', refundOf(shop, paymentId))).toBe(200)
      expect([await status(orderId), await booked(orderId)]).toEqual(['partially_refunded', [1190n, -190n]])
      shop.server.onRead = () => undefined
      expect(await shop.event('PAYMENT.CAPTURE.REFUNDED', refundOf(shop, paymentId))).toBe(200)
      await shop.finish(orderId)
      expect([await booked(orderId), shop.reports.length]).toEqual([[1190n, -190n], 1])
    })

    it('is seen before the shop refunds, so nobody gets more than they paid', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      shop.server.refundByHand(paymentId, '1.90')
      await expect(shop.refund(staff, orderId, await all(orderId, 1190n), 'all')).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_PAID' })
      expect([await booked(orderId), shop.server.sentByShop(paymentId)]).toEqual([[1190n, -190n], 0])
    })

    it('stops the delivery when it went back before the shop saw the payment', async () => {
      const shop = open()
      const { orderId, paymentId } = await shop.checkout()
      shop.server.approve(paymentId)
      shop.server.capture(shop.server.orders.get(paymentId)!)
      shop.server.refundByHand(paymentId, '1.90')
      expect(await shop.finish(orderId)).toEqual({ status: 'partially_refunded' })
      expect(await shop.event('PAYMENT.CAPTURE.COMPLETED', captureOf(paymentId))).toBe(200)
      expect([await booked(orderId), await countGrantsForOrder(db, orderId), (await row(orderId)).done]).toEqual([[1190n, -190n], 0, true])
      expect(shop.reports).toEqual([expect.stringContaining('are not delivered by themselves')])
    })

    it('leaves the decision to a user with orders.manage, who closes it with markDelivered', async () => {
      const shop = open()
      const { orderId, paymentId } = await shop.checkout()
      await expect(shop.markDelivered(staff, orderId)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' })
      shop.server.approve(paymentId)
      shop.server.capture(shop.server.orders.get(paymentId)!)
      shop.server.refundByHand(paymentId, '1.90')
      await shop.finish(orderId)
      expect((await row(orderId)).note).toContain('then call markDelivered')
      await expect(shop.markDelivered({ userId: BUYER_ID, capabilities: [] }, orderId)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' })
      await shop.markDelivered(staff, orderId)
      await shop.markDelivered(staff, orderId)
      expect(await row(orderId)).toMatchObject({ delivered: true, done: true, note: expect.stringContaining('1.90 USD') })
      expect((await row(orderId)).note).not.toContain('delivered')
      await wait(orderId, '2 hours')
      expect([await shop.finishOpen(), await shop.finish(orderId), await countGrantsForOrder(db, orderId)]).toEqual([0, { status: 'partially_refunded' }, 0])
    })

    it('is booked at once when PayPal no longer knows the order, only the payment', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      shop.server.onRead = () => refusal('INVALID_RESOURCE_ID', 404)
      expect(await shop.refund(staff, orderId, await all(orderId, 190n), 'one')).toEqual({ kind: 'refunded' })
      expect([await status(orderId), await booked(orderId), await row(orderId)]).toEqual(['partially_refunded', [1190n, -190n], expect.objectContaining({ done: true, note: null })])
      shop.server.refundByHand(paymentId, '1.00')
      expect(await shop.event('PAYMENT.CAPTURE.REFUNDED', refundOf(shop, paymentId))).toBe(200)
      expect([await booked(orderId), shop.server.sentInAll(paymentId)]).toEqual([[1190n, -190n, -100n], 290])
    })

    it('ends an order that is paid, undelivered and refunded in full', async () => {
      const shop = open()
      const { orderId, paymentId } = await shop.checkout()
      shop.server.approve(paymentId)
      shop.ports.setResolveBlobKey(async () => '')
      await shop.finish(orderId)
      shop.server.refundByHand(paymentId, '11.90')
      shop.ports.setResolveBlobKey(async (line) => `blob:${line.id}`)
      await wait(orderId, '10 minutes')
      expect(await shop.finishOpen()).toBe(1)
      await wait(orderId, '10 minutes')
      expect(await shop.finishOpen()).toBe(0)
      expect([await status(orderId), await booked(orderId), await countGrantsForOrder(db, orderId)]).toEqual(['refunded', [1190n, -1190n], 0])
    })

    it('waits with the delivery while PayPal still works on it', async () => {
      const shop = open()
      const { orderId, paymentId } = await shop.checkout()
      shop.server.approve(paymentId)
      shop.server.capture(shop.server.orders.get(paymentId)!)
      shop.server.refundByHand(paymentId, '11.90', 'PENDING')
      await shop.finish(orderId)
      expect([await countGrantsForOrder(db, orderId), (await row(orderId)).done]).toEqual([0, false])
      shop.server.unit(paymentId).payments!.refunds[0]!.status = 'COMPLETED'
      await wait(orderId, '10 minutes')
      await shop.finishOpen()
      expect([await status(orderId), await booked(orderId), await countGrantsForOrder(db, orderId)]).toEqual(['refunded', [1190n, -1190n], 0])
    })

    it('says so when PayPal takes a payment back', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      expect(await shop.event('PAYMENT.CAPTURE.REVERSED', refundOf(shop, paymentId))).toBe(200)
      expect(await shop.event('PAYMENT.CAPTURE.REVERSED', refundOf(shop, paymentId))).toBe(200)
      expect(shop.reports).toEqual([expect.stringContaining(`PayPal took back the payment of order ${orderId}`)])
      expect((await row(orderId)).note).toBe(shop.reports[0])
    })

    it('delivers nothing after PayPal took the payment back', async () => {
      const shop = open()
      const { orderId, paymentId } = await shop.checkout()
      shop.server.approve(paymentId)
      shop.ports.setResolveBlobKey(async () => '')
      await shop.finish(orderId)
      await shop.event('PAYMENT.CAPTURE.REVERSED', refundOf(shop, paymentId))
      shop.ports.setResolveBlobKey(async (line) => `blob:${line.id}`)
      await wait(orderId, '10 minutes')
      await shop.finishOpen()
      expect([await countGrantsForOrder(db, orderId), (await row(orderId)).done]).toEqual([0, true])
      expect((await row(orderId)).note).toContain('are not delivered by themselves')
    })
  })

  describe('a refund that does not end at once', () => {
    it('is finished by the timer when PayPal holds it', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      shop.server.refundStatus = 'PENDING'
      expect(await shop.refund(staff, orderId, await all(orderId, 1190n), 'all')).toEqual({ kind: 'pending' })
      await wait(orderId, '2 days')
      await shop.finishOpen()
      expect([await status(orderId), await booked(orderId), shop.reports]).toEqual(['paid', [1190n], []])
      shop.server.unit(paymentId).payments!.refunds[0]!.status = 'COMPLETED'
      await wait(orderId, '2 hours')
      await shop.finishOpen()
      expect([await status(orderId), await booked(orderId), shop.server.sentInAll(paymentId)]).toEqual(['refunded', [1190n, -1190n], 1190])
    })

    it('is not sent again while PayPal holds it, also when PayPal forgot the request', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      const part = await all(orderId, 190n)
      shop.server.refundStatus = 'PENDING'
      expect(await shop.refund(staff, orderId, part, 'one')).toEqual({ kind: 'pending' })
      shop.server.forgetRequests()
      await wait(orderId, '10 minutes')
      await shop.finishOpen()
      expect(await shop.refund(staff, orderId, part, 'one')).toEqual({ kind: 'pending' })
      expect(shop.server.sentInAll(paymentId)).toBe(190)
      shop.server.unit(paymentId).payments!.refunds[0]!.status = 'COMPLETED'
      expect(await shop.refund(staff, orderId, part, 'one')).toEqual({ kind: 'refunded' })
      expect([await booked(orderId), shop.server.sentInAll(paymentId), shop.reports]).toEqual([[1190n, -190n], 190, []])
    })

    it('is not sent any more after a day, and ends with what a person saw at PayPal', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      const part = await all(orderId, 190n)
      shop.server.refuseRefund = () => new Response('', { status: 503 })
      await expect(shop.refund(staff, orderId, part, 'one')).rejects.toMatchObject({ code: 'REFUND_OPEN' })
      shop.server.refuseRefund = () => undefined
      await wait(orderId, '25 hours')
      await shop.finishOpen()
      const intentId = (await db.select().from(refundIntent).where(eq(refundIntent.orderId, orderId)))[0]!.id
      expect(shop.reports).toEqual([expect.stringContaining(`Refund ${intentId} of order ${orderId} is open for a day`)])
      expect([await shop.refund(staff, orderId, part, 'one'), shop.server.sentInAll(paymentId)]).toEqual([{ kind: 'pending' }, 0])

      expect(await resolvePendingRefund(db, { intentId, outcome: { status: 'not_sent' } })).toBe('resolved')
      expect(await shop.refund(staff, orderId, part, 'two')).toEqual({ kind: 'refunded' })
      expect([await booked(orderId), shop.server.sentInAll(paymentId), (await row(orderId)).note]).toEqual([[1190n, -190n], 190, null])
    })

    it('is over when PayPal could not make it, and can be asked for again', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      shop.server.refundStatus = 'PENDING'
      await shop.refund(staff, orderId, await all(orderId, 190n), 'one')
      Object.assign(shop.server.unit(paymentId).payments!, { captures: [{ ...shop.server.unit(paymentId).payments!.captures[0]!, status: 'COMPLETED' }] })
      shop.server.unit(paymentId).payments!.refunds[0]!.status = 'FAILED'
      await wait(orderId, '10 minutes')
      await shop.finishOpen()
      expect((await db.select().from(refundIntent).where(eq(refundIntent.orderId, orderId))).map((intent) => intent.status)).toEqual(['failed'])
      expect(await booked(orderId)).toEqual([1190n])
      const failed = expect.stringContaining(`Refund "one" of order ${orderId} did not go through`)
      await shop.finish(orderId)
      expect([shop.reports, (await row(orderId)).note]).toEqual([[failed], failed])
      shop.server.refundStatus = 'COMPLETED'
      expect(await shop.refund(staff, orderId, await all(orderId, 190n), 'two')).toEqual({ kind: 'refunded' })
      expect([(await row(orderId)).note, await booked(orderId)]).toEqual([null, [1190n, -190n]])
    })

    it('is reported when the timer sends it again and PayPal refuses it', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      shop.server.refuseRefund = () => new Response('', { status: 503 })
      await expect(shop.refund(staff, orderId, await all(orderId, 190n), 'one')).rejects.toMatchObject({ code: 'REFUND_OPEN' })
      shop.server.refuseRefund = () => refusal('TRANSACTION_DISPUTED')
      for (let run = 0; run < 3; run += 1) {
        await wait(orderId, '10 minutes')
        await shop.finishOpen()
      }
      const failed = expect.stringContaining(`Refund "one" of order ${orderId} did not go through`)
      expect([shop.reports, await row(orderId), shop.server.sentInAll(paymentId)]).toEqual([[failed], expect.objectContaining({ note: failed, done: true }), 0])
    })

    it('refuses an ID that belongs to another refund, and says nothing about an open one', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      await shop.refund(staff, orderId, await all(orderId, 190n), 'one')
      await expect(shop.refund(staff, orderId, await all(orderId, 200n), 'one')).rejects.toMatchObject({ code: 'ORDER_IDEMPOTENCY_CONFLICT' })
      shop.server.refuseRefund = () => refusal('TRANSACTION_DISPUTED')
      await expect(shop.refund(staff, orderId, await all(orderId, 200n), 'two')).rejects.toMatchObject({ code: 'REFUND_FAILED' })
      await expect(shop.refund(staff, orderId, await all(orderId, 200n), 'two')).rejects.toMatchObject({ code: 'ORDER_IDEMPOTENCY_CONFLICT' })
      expect(shop.server.sentInAll(paymentId)).toBe(190)
    })

    it('tells the caller not to send the money by hand after a lost answer, and is sent once', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      shop.server.loseAnswers = 1
      const lost = shop.refund(staff, orderId, await all(orderId, 190n), 'one')
      await expect(lost).rejects.toMatchObject({ code: 'REFUND_OPEN', context: { orderId, operationId: 'one' }, message: expect.stringContaining('do not refund it by hand') })
      await wait(orderId, '10 minutes')
      await shop.finishOpen()
      expect(await shop.refund(staff, orderId, await all(orderId, 190n), 'one')).toEqual({ kind: 'refunded' })
      expect([await booked(orderId), shop.server.sentInAll(paymentId)]).toEqual([[1190n, -190n], 190])
    })

    it('is over when PayPal refuses it, and nothing was sent', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      shop.server.refuseRefund = () => refusal('TRANSACTION_DISPUTED')
      await expect(shop.refund(staff, orderId, await all(orderId, 190n), 'one')).rejects.toMatchObject({ code: 'REFUND_FAILED', message: expect.stringContaining('TRANSACTION_DISPUTED') })
      shop.server.refuseRefund = () => undefined
      await wait(orderId, '10 minutes')
      await shop.finishOpen()
      expect([await booked(orderId), shop.server.sentInAll(paymentId)]).toEqual([[1190n], 0])
      expect(await shop.refund(staff, orderId, await all(orderId, 190n), 'two')).toEqual({ kind: 'refunded' })
      expect(shop.server.sentInAll(paymentId)).toBe(190)
    })

    it('is booked by the next run when the ledger failed', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      await pool.query('ALTER TABLE ledger_entries ADD CONSTRAINT no_refunds CHECK (delta > 0) NOT VALID')
      try {
        await expect(shop.refund(staff, orderId, await all(orderId, 190n), 'one')).rejects.toMatchObject({ code: 'REFUND_OPEN' })
        expect([await status(orderId), await booked(orderId)]).toEqual(['paid', [1190n]])
      } finally {
        await pool.query('ALTER TABLE ledger_entries DROP CONSTRAINT no_refunds')
      }
      await wait(orderId, '10 minutes')
      await shop.finishOpen()
      expect([await status(orderId), await booked(orderId), shop.server.sentInAll(paymentId)]).toEqual(['partially_refunded', [1190n, -190n], 190])
    })

    it('is never sent by the timer when it was not asked for here', async () => {
      const shop = open()
      const { orderId, paymentId } = await paid(shop)
      await executeRefund(db, orderId, await all(orderId, 190n), async () => ({ kind: 'pending' }), { isAdmin: true }, { operationId: 'other' })
      await wait(orderId, '10 minutes')
      expect(await shop.finishOpen()).toBe(1)
      expect([shop.server.sentInAll(paymentId), await booked(orderId)]).toEqual([0, [1190n]])
    })
  })

  /** Before step `at`, or after it: then the step was done, by PostgreSQL or by PayPal, and only its answer gets lost. */
  type Stop = { at: number; after?: boolean }
  const nowhere: Stop = { at: Infinity }

  /** A server process with its own connections. Once it stops, nothing gets through any more, and PostgreSQL ends its connections. */
  function processThatStops(server: Shop['server'], { at, after = false }: Stop) {
    const name = `stops-${crypto.randomUUID()}`
    const own = new pg.Pool({ ...pool.options, max: 5, application_name: name })
    const state = { steps: 0, stopped: false, names: [''] }
    const disconnect = () => pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [name])
    const stop = async () => {
      state.stopped = true
      await disconnect()
    }
    const step = async <T>(run: () => Promise<T>, called = ''): Promise<T> => {
      state.steps += 1
      state.names[state.steps] = called
      const here = state.steps === at
      if (here && !after) await stop()
      if (state.stopped) throw new Error('the server stopped')
      const result = await run()
      if (here) await stop()
      if (state.stopped) throw new Error('the server stopped')
      return result
    }
    own.on('error', () => {})
    own.on('connect', (client) => {
      client.on('error', () => {})
      type Query = (...args: unknown[]) => Promise<unknown>
      const query = client.query.bind(client) as unknown as Query
      const stepped: Query = (...args) => {
        const done = args.at(-1)
        if (typeof done !== 'function') return step(() => query(...args))
        return step(() => query(...args.slice(0, -1))).then((result) => done(null, result), (error: unknown) => done(error))
      }
      Object.assign(client, { query: stepped })
    })
    server.step = step
    const database = withTransactionIdentity(drizzle(own, { schema: paymentsDbSchema })) as unknown as Db
    // A connection that stopped at its BEGIN never comes back to its pool, so the pool can't close it.
    const end = async () => {
      server.step = (run) => run()
      own.end().catch(() => {})
      await disconnect()
    }
    return { state, database, end }
  }

  const kinds = ['refund', 'refund after one by hand', 'event of one by hand'] as const

  /**
   * Where to stop: at every ninth step, and always where PayPal sends the money. `EVERY_STOP=1` takes all of them, about 600 stops:
   * EVERY_STOP=1 pnpm --filter @openprim/commerce-checkout exec vitest run src/paypal/paypal.test.ts
   */
  const everyStop = process.env.EVERY_STOP === '1'
  const stopsIn = (steps: number, sending = 0) => Array.from({ length: steps }, (_, index) => index + 1)
    .filter((at) => everyStop || at % 9 === 0 || at === sending)

  /** Stops one call, and the timer after it too if `second` is given. Then the timer runs undisturbed, and the money is compared. */
  async function stopped(kind: typeof kinds[number], first: Stop, second?: Stop) {
    const shop = open()
    const { orderId, paymentId } = await paid(shop)
    const byHand = kind !== 'refund'
    const wanted = kind === 'refund' ? 190n : 1000n
    const part = await all(orderId, wanted)
    if (byHand) shop.server.refundByHand(paymentId, '1.90')
    const called = processThatStops(shop.server, first)
    const process = shop.on(called.database)
    await (kind === 'event of one by hand' ? process.finish(orderId) : process.refund(staff, orderId, part, 'one')).catch(() => {})
    await called.end()

    const asked = await db.select().from(refundIntent).where(eq(refundIntent.operationId, 'checkout-refund:one')).then((found) => found.some((intent) => intent.orderId === orderId))
    const sendsMoney = (names: string[]) => names.findIndex((name) => name.startsWith('POST') && name.endsWith('/refund'))
    let [timerSteps, timerSending] = [0, 0]
    if (second) {
      await wait(orderId, '10 minutes')
      const timer = processThatStops(shop.server, second)
      await shop.on(timer.database).finishOpen().catch(() => {})
      await timer.end()
      timerSteps = timer.state.steps
      timerSending = sendsMoney(timer.state.names)
    }
    for (let run = 0; run < 2; run += 1) {
      await wait(orderId, '10 minutes')
      await shop.finishOpen()
    }
    const where = `${kind}, stopped at ${JSON.stringify([first, second])}`
    expect([where, shop.server.sentByShop(paymentId)]).toEqual([where, asked ? Number(wanted) : 0])

    // Then the same is asked for again.
    if (kind === 'event of one by hand') await shop.finish(orderId)
    else expect([where, await shop.refund(staff, orderId, part, 'one')]).toEqual([where, { kind: 'refunded' }])
    const sent = kind === 'event of one by hand' ? 0 : Number(wanted)
    expect([where, shop.server.sentByShop(paymentId), (await booked(orderId)).reduce((sum, delta) => sum + delta, 0n)])
      .toEqual([where, sent, 1190n - BigInt(shop.server.sentInAll(paymentId))])
    await wait(orderId, '10 minutes')
    await shop.finishOpen()
    expect([where, await status(orderId), (await row(orderId)).done]).toEqual([where, shop.server.sentInAll(paymentId) === 1190 ? 'refunded' : 'partially_refunded', true])
    return { steps: called.state.steps, sending: sendsMoney(called.state.names), timerSteps, timerSending }
  }

  it.each(kinds)('sends what was asked for and no more, wherever the server stops or an answer gets lost: %s', async (kind) => {
    const { steps, sending } = await stopped(kind, nowhere)
    expect(steps).toBeGreaterThan(15)
    const stops = stopsIn(steps, sending)
    for (const at of stops) {
      await stopped(kind, { at })
      await stopped(kind, { at, after: true })
    }
    console.log(`${kind}: ${stops.length * 2} single stops`)
  }, 480_000)

  // Not for the event: PayPal sends it again, so the timer has nothing to do there.
  it.each(['refund', 'refund after one by hand'] as const)('sends no more when the timer stops as well: %s', async (kind) => {
    const { steps, sending } = await stopped(kind, nowhere)
    expect(sending).toBeGreaterThan(0)
    // The worst case: PayPal sent the money, its answer got lost, and then the timer stops at any step.
    const worst = { at: sending, after: true }
    const { timerSteps, timerSending } = await stopped(kind, worst, nowhere)
    expect(timerSteps).toBeGreaterThan(10)
    const [later, pairs] = [stopsIn(timerSteps, timerSending), stopsIn(steps)]
    for (const at of later) {
      await stopped(kind, worst, { at })
      await stopped(kind, worst, { at, after: true })
    }
    // The call stopped before it asked PayPal, so the timer sends the money alone.
    const unsent = { at: sending }
    const alone = (await stopped(kind, unsent, nowhere)).timerSending
    expect(alone).toBeGreaterThan(0)
    await stopped(kind, unsent, { at: alone })
    await stopped(kind, unsent, { at: alone, after: true })
    // Any two stops: a step of the call together with another step of the timer.
    for (const at of pairs) await stopped(kind, { at, after: at % 2 === 0 }, { at: 1 + (at * 7) % timerSteps, after: at % 3 === 0 })
    console.log(`${kind}: ${later.length * 2 + 2 + pairs.length} double stops`)
  }, 480_000)

  it('sends one refund when two servers are asked for it and the timer runs', async () => {
    const shop = open()
    const { orderId, paymentId } = await paid(shop)
    const [first, second] = [processThatStops(shop.server, nowhere), processThatStops(shop.server, nowhere)]
    const part = await all(orderId, 190n)
    await wait(orderId, '10 minutes')
    await Promise.all([shop.on(first.database).refund(staff, orderId, part, 'one'), shop.on(second.database).refund(staff, orderId, part, 'one'), shop.finishOpen(), shop.finish(orderId)])
    await first.end()
    await second.end()
    const left = await pool.query(`SELECT count(*)::int AS open FROM pg_stat_activity WHERE application_name LIKE 'stops-%'`)
    expect(left.rows[0].open).toBeLessThan(10)
    expect([await status(orderId), await booked(orderId), shop.server.sentInAll(paymentId)]).toEqual(['partially_refunded', [1190n, -190n], 190])
  })
})

describe('a purchase paid with PayPal', () => {
  let db: PurchaseFixtureDb
  beforeAll(async () => { db = await makePurchaseFixture() }, 120_000)
  beforeEach(async () => {
    await resetPurchaseFixture(db)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })
  afterAll(async () => { await db?.$client.close() })

  const config = purchaseDeps()
  config.markets[0]!.provider = 'paypal'
  const actor = { userId: BUYER }

  /** Claims a purchase and makes PayPal's order for it. */
  async function open() {
    const { server, paypal } = fakePaypal('BUY')
    const recordPurchase = (purchaseId: string, result: PaypalCaptureResult | null) => recordPaypalPurchase({ db, purchaseDeps: config }, purchaseId, result)
    const { id } = await db.transaction((tx) => preparePurchase(tx, config, actor, purchaseRequest(), attribution))
    const claim = await db.transaction((tx) => claimPurchaseCharge(tx, config, actor, id))
    const charge = claim!.request!
    const charged = await paypal.charge({ ...charge, paypal: { returnUrl: 'https://shop.example/paypal/return', cancelUrl: 'https://shop.example/cart' } })
    if (charged.kind !== 'requires_client_action') throw new Error(`Expected an approval page, got ${charged.kind}`)
    const request = { ...charge, providerRef: charged.providerRef }
    const capture = () => paypal.captureOrder(request).catch((error: unknown) => {
      if (isChargeFailedError(error)) return null
      throw error
    })
    return { id, server, paypal, request, capture, record: async () => recordPurchase(id, await capture()), recordPurchase }
  }

  it('waits for the approval and for PayPal, then is paid, and refunded by the payment', async () => {
    const { id, server, paypal, request, record } = await open()
    expect((await record()).state).toBe('unknown')
    server.captureStatus = 'PENDING'
    server.approve(request.providerRef)
    expect((await record()).state).toBe('unknown')
    server.unit(request.providerRef).payments!.captures[0]!.status = 'COMPLETED'
    const paid = await record()
    expect(paid).toMatchObject({ state: 'paid', providerRef: `CAP${request.providerRef}` })

    const { items } = (await getOrderFinance(db, { isAdmin: true }, paid.orderId))!
    const { id: refundId } = await db.transaction((tx) => requestOrderRefund(tx, { isAdmin: true }, {
      orderId: paid.orderId, operationId: 'one-item', items: [{ itemId: items[0]!.id, amountMinor: items[0]!.totalMinor }],
    }))
    const refund = (await db.transaction((tx) => claimOrderRefundDispatch(tx, refundId)))!
    const returned = await paypal.refund({
      refundId, refundKey: refund.refundKey, chargeKey: refund.chargeKey, providerChargeId: refund.providerChargeRef!, amount: Number(refund.externalMinor),
    })
    if (returned.kind !== 'refunded') throw new Error(`Expected a refund, got ${returned.kind}`)
    await expect(db.transaction((tx) => recordPurchaseRefundOutcome(tx, config, id, refundId, {
      kind: 'refunded', provider: 'paypal', providerRef: returned.providerRef, amountMinor: BigInt(returned.amount), currency: returned.currency,
    }))).resolves.toBeDefined()
    expect(server.unit(request.providerRef).payments!.refunds).toHaveLength(1)
  })

  it('is paid once when the return page, the webhook and the timer all record it', async () => {
    const { server, request, record } = await open()
    server.approve(request.providerRef)
    const [first, ...others] = await Promise.all([record(), record(), record()])
    expect(first!.state).toBe('paid')
    expect(others).toEqual([first, first])
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(await record()).toEqual(first)
    expect(await db.select().from(ledgerEntries)).toHaveLength(1)
  })

  it('says how to record it when it is recorded as pending, and is paid after that', async () => {
    const { id, server, request, record } = await open()
    const pending = (providerRef: string) => db.transaction((tx) => recordPurchaseOutcome(tx, config, id, {
      kind: 'pending', provider: 'paypal', providerRef, amountMinor: BigInt(request.amount), currency: request.currency,
    }))
    await expect(pending(request.providerRef)).rejects.toMatchObject({
      code: 'PURCHASE_INVALID_INPUT', field: 'outcome.kind', message: expect.stringContaining("'unknown' until PayPal has the money"),
    })
    server.approve(request.providerRef)
    expect((await record()).state).toBe('paid')
  })

  it('is paid with a reference that was saved before', async () => {
    const { id, server, request, record } = await open()
    const providerRef = `CAP${request.providerRef}`
    await db.update(purchaseSession).set({ providerRef }).where(eq(purchaseSession.id, id))
    await expect(db.transaction((tx) => recordPurchaseOutcome(tx, config, id, {
      kind: 'pending', provider: 'paypal', providerRef, amountMinor: BigInt(request.amount), currency: request.currency,
    }))).resolves.toMatchObject({ state: 'committed', providerRef })
    server.approve(request.providerRef)
    expect(await record()).toMatchObject({ state: 'paid', providerRef })
  })

  it('says so once when PayPal had sent part of the money back before it was recorded', async () => {
    const { id, server, request, record } = await open()
    server.approve(request.providerRef)
    server.capture(server.orders.get(request.providerRef)!)
    const { captures, refunds } = server.unit(request.providerRef).payments!
    captures[0]!.status = 'PARTIALLY_REFUNDED'
    refunds.push({ id: 'REF1', status: 'COMPLETED', amount: { currency_code: request.currency, value: '1.90' } })
    expect((await record()).state).toBe('paid')
    expect((await record()).state).toBe('paid')
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(`Look at purchase ${id}: it's booked in full, but PayPal had sent back 190 of ${request.amount} USD`))

    const { orderId } = await record()
    const { items } = (await getOrderFinance(db, { isAdmin: true }, orderId))!
    const { id: refundId } = await db.transaction((tx) => requestOrderRefund(tx, { isAdmin: true }, { orderId, operationId: 'REF1', items: [{ itemId: items[0]!.id, amountMinor: 190n }] }))
    await db.transaction((tx) => claimOrderRefundDispatch(tx, refundId))
    await db.transaction((tx) => recordPurchaseRefundOutcome(tx, config, id, refundId, { kind: 'refunded', provider: 'paypal', providerRef: 'REF1', amountMinor: 190n, currency: 'USD' }))
    expect((await db.select().from(ledgerEntries)).map((entry) => entry.delta)).toEqual([BigInt(request.amount), -190n])
  })

  it('is given up with null, and its stock is free again', async () => {
    const { id, record, recordPurchase } = await open()
    expect((await record()).state).toBe('unknown')
    expect((await recordPurchase(id, null)).state).toBe('cancelled')
    expect((await db.select().from(stockReservation)).map((row) => row.releasedAt !== null)).toEqual([true, true])
  })

  it('is cancelled when PayPal refuses for good, and says so when money comes after that', async () => {
    const { id, server, request, record } = await open()
    server.approve(request.providerRef)
    server.refuseCapture = () => refusal('PAYER_CANNOT_PAY')
    const cancelled = await record()
    expect(cancelled.state).toBe('cancelled')
    expect(await record()).toEqual(cancelled)
    expect(console.error).not.toHaveBeenCalled()
    server.capture(server.orders.get(request.providerRef)!)
    expect(await record()).toEqual(cancelled)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(`Look at purchase ${id}`))
  })
})
