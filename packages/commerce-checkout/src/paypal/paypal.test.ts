// Takes whole checkouts through the PayPal adapter: the README's example, on PostgreSQL, against a PayPal that keeps its orders.
import { readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import type pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { isChargeFailedError } from '@openprim/billing'
import { PaypalProvider } from '@openprim/billing/paypal'
import type { FulfillmentDbSchema } from '@openprim/commerce-fulfillment'
import { order, orderLine } from '@openprim/commerce-orders'
import { claimOrderRefundDispatch, getOrderFinance, requestOrderRefund } from '@openprim/commerce-orders/finance'
import { stockReservation } from '@openprim/commerce-inventory'
import type { TransactionalDatabase } from '@openprim/db'
import { ledgerEntries } from '@openprim/ledger'
import { paypalCheckout, paypalOrders, paypalPurchases } from './paypal-example.js'
import { pushWebhookEventsTable, startPg } from './pg-harness.js'
import { claimPurchaseCharge, preparePurchase, purchaseSession, recordPurchaseOutcome, recordPurchaseRefundOutcome } from './purchase.js'
import { attribution, BUYER, deps as purchaseDeps, makePurchaseFixture, type PurchaseFixtureDb, request as purchaseRequest, resetPurchaseFixture } from './purchase-fixture.test-support.js'
import type { CheckoutDbSchema } from './schema.js'
import { settleCheckout } from './settle.js'
import { startCheckout } from './start.js'
import { getCheckoutStatus } from './status.js'
import { ageOrder, baseCheckoutInput, BUYER_ID, countGrantsForOrder, createTrackingLedger, seedDigitalVariant, VARIANT_DIGITAL } from './test-fixtures.js'
import { createFakeIntentStore, createFakePaymentProvider, createPgDedupStore, fakeFulfillmentPorts } from './testing/index.js'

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
    refundByHand(id: string, value: string) { refund(`CAP${id}`, { amount: { currency_code: 'USD', value }, custom_id: '' }) },
  }
  const refund = (captureId: string, body: { amount: Money; custom_id: string }) => {
    const { payments } = server.unit(captureId.replace(/^CAP/, ''))
    const [capture] = payments!.captures
    const refunded = payments!.refunds.reduce((sum, entry) => sum + cents(entry.amount), 0) + cents(body.amount)
    if (refunded > cents(capture!.amount)) return refusal('REFUND_AMOUNT_EXCEEDED')
    const entry = { id: `REF${payments!.refunds.length + 1}${captureId}`, status: server.refundStatus, ...body }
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
      first = refund(id, JSON.parse(body))
    } else {
      const asked = server.orders.get(id)!
      first = server.refuseCapture(asked) ?? (asked.purchase_units[0]!.payments ? refusal('ORDER_ALREADY_CAPTURED') : server.capture(asked))
    }
    known.set(requestId, () => first.clone())
    return first.clone()
  }
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    const response = answer(init?.method ?? 'GET', pathname, new Headers(init?.headers).get('paypal-request-id') ?? '', String(init?.body ?? ''))
    if (server.loseAnswers > 0 && init?.method === 'POST' && pathname !== '/v1/oauth2/token') {
      server.loseAnswers -= 1
      throw new TypeError('fetch failed')
    }
    return response
  }
  return { server, paypal: new PaypalProvider({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher as typeof fetch }) }
}

it('the PayPal example of the README is the code these tests run', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const [purchaseImports, top, flow, purchases] = [...read('./paypal-example.ts').matchAll(/^ *\/\/ README\n([\s\S]*?)^ *\/\/ README end\n/gm)].map((match) => match[1]!)
  const example = [top, flow!.replace(/^ {2}/gm, '')].join('\n').replace("'./index.js'", "'@openprim/commerce-checkout'")
  expect(read('../README.md')).toContain(`\`\`\`ts\n${example}\`\`\`\n`)
  const purchaseExample = [purchaseImports, purchases!.replace(/^ {2}/gm, '')].join('\n').replace("'./purchase.js'", "'@openprim/commerce-checkout/purchase'")
  expect(read('../README.md')).toContain(`\`\`\`ts\n${purchaseExample}\`\`\`\n`)
})

describe('a checkout paid with PayPal', () => {
  let db: TransactionalDatabase<CheckoutDbSchema>
  let pool: pg.Pool
  let stop: (() => Promise<void>) | undefined
  let shops = 0

  beforeAll(async () => {
    const started = await startPg()
    db = started.db
    pool = started.pool
    stop = started.stop
    await pushWebhookEventsTable(pool)
    await pool.query('CREATE TABLE paypal_orders (order_id uuid PRIMARY KEY, paypal_id text UNIQUE, done boolean NOT NULL DEFAULT false)')
    await seedDigitalVariant(db, { variantId: VARIANT_DIGITAL, amount: 1000n })
  }, 120_000)
  afterAll(async () => { await stop?.() }, 30_000)
  beforeEach(async () => {
    // The timer looks at every order, so earlier tests must not leave open ones.
    await pool.query(`UPDATE "order" SET status = 'failed' WHERE status = 'charging'`)
    // The signature of a webhook has its own tests.
    vi.spyOn(crypto.subtle, 'importKey').mockResolvedValue({} as CryptoKey)
    vi.spyOn(crypto.subtle, 'verify').mockResolvedValue(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })

  function open() {
    shops += 1
    const { server, paypal } = fakePaypal(`SHOP${shops}X`)
    const { ledger, calls } = createTrackingLedger()
    const fulfillment = fakeFulfillmentPorts({ db: db as unknown as TransactionalDatabase<FulfillmentDbSchema> })
    const intentStore = createFakeIntentStore()
    const shop = paypalCheckout({ db, paypal, ledger, intentStore, fulfillment, dedupStore: createPgDedupStore(pool) })
    let events = 0
    return {
      ...shop, server, fulfillment,
      /** The README's way to start: gives the approval page also after a lost answer. */
      start: shop.checkout,
      /** Checks a cart out and returns the order with PayPal's ID for it. */
      checkout: async (input = baseCheckoutInput()) => {
        const { orderId, clientSecret } = await shop.checkout(input)
        const [saved] = await db.select().from(paypalOrders).where(eq(paypalOrders.orderId, orderId))
        expect(clientSecret).toBe(page(saved!.paypalId!))
        return { orderId, paypalId: saved!.paypalId! }
      },
      deliver: async (event_type: string, resource: Json, id = `WH-${shops}-${events += 1}`) => {
        const headers = {
          'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api-m.paypal.com/v1/notifications/certs/CERT-1',
          'paypal-transmission-id': 't-1', 'paypal-transmission-sig': 'c2ln', 'paypal-transmission-time': '2026-12-23T10:00:00Z',
        }
        const body = JSON.stringify({ id, event_type, resource })
        return (await shop.paypalWebhook(new Request('https://shop.example/webhooks/paypal', { method: 'POST', headers, body }))).status
      },
      status: async (orderId: string) => (await db.select().from(order).where(eq(order.id, orderId)))[0]?.status,
      /** What the ledger has: each key once. */
      booked: () => [...new Map(calls.map((call) => [call.key, call.delta])).values()],
    }
  }
  const captureOf = (id: string) => ({ id: `CAP${id}`, supplementary_data: { related_ids: { order_id: id } } })
  const lineOf = async (orderId: string) => (await db.select().from(orderLine).where(eq(orderLine.orderId, orderId)))[0]!.id

  it('goes from the cart to the delivered order', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    expect(shop.server.bodies).toMatchObject([{
      intent: 'CAPTURE',
      purchase_units: [{ custom_id: `charge:${orderId}`, amount: { currency_code: 'USD', value: '11.90' } }],
      payment_source: { paypal: { experience_context: { return_url: `https://shop.example/paypal/return?order=${orderId}`, cancel_url: 'https://shop.example/cart' } } },
    }])
    await expect(getCheckoutStatus(shop.deps, orderId, { userId: BUYER_ID })).resolves.toEqual({ status: 'charging', clientSecret: page(paypalId) })
    await expect(shop.finishOrder(orderId)).resolves.toMatchObject({ kind: 'requires_client_action', clientSecret: page(paypalId) })

    shop.server.approve(paypalId)
    await expect(shop.finishOrder(orderId)).resolves.toMatchObject({ kind: 'settled', amount: 1190, currency: 'USD' })
    expect(await shop.status(orderId)).toBe('paid')
    expect(await countGrantsForOrder(db, orderId)).toBe(1)

    expect(await shop.deliver('CHECKOUT.ORDER.APPROVED', { id: paypalId })).toBe(200)
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(paypalId))).toBe(200)
    await shop.finishOpenOrders()
    expect(shop.booked()).toEqual([1190n])
    expect(await countGrantsForOrder(db, orderId)).toBe(1)
  })

  it('gives the same approval page when the buyer checks the same cart out again', async () => {
    const shop = open()
    const input = baseCheckoutInput()
    expect(await shop.checkout(input)).toEqual(await shop.checkout(input))
    expect(shop.server.orders.size).toBe(1)
  })

  it('is finished by the webhook when the buyer closes the tab, also when PayPal holds the payment first', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.captureStatus = 'PENDING'
    shop.server.approve(paypalId)
    expect(await shop.deliver('CHECKOUT.ORDER.APPROVED', { id: paypalId })).toBe(200)
    expect(await shop.status(orderId)).toBe('charging')
    shop.server.unit(paypalId).payments!.captures[0]!.status = 'COMPLETED'
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(paypalId))).toBe(200)
    expect(await shop.status(orderId)).toBe('paid')
    expect(shop.booked()).toEqual([1190n])
  })

  it('is refunded in part and then completely, each refund once', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    await shop.finishOrder(orderId)
    const orderLineId = await lineOf(orderId)
    const part = [{ orderLineId, qty: 1, amount: 190n }]
    await expect(shop.refundOrder(orderId, part, 'part')).resolves.toMatchObject({ kind: 'refunded', amount: 190, currency: 'USD' })
    await expect(shop.refundOrder(orderId, part, 'part')).resolves.toMatchObject({ kind: 'refunded', amount: 190 })
    expect(await shop.status(orderId)).toBe('partially_refunded')
    await expect(shop.refundOrder(orderId, [{ orderLineId, qty: 1, amount: 1000n }], 'rest')).resolves.toMatchObject({ kind: 'refunded', amount: 1000 })
    expect(await shop.status(orderId)).toBe('refunded')

    expect(shop.server.unit(paypalId).payments!.refunds.map((refund) => refund.amount.value)).toEqual(['1.90', '10.00'])
    expect(shop.booked()).toEqual([1190n, -190n, -1000n])
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(paypalId))).toBe(200)
    expect(await shop.status(orderId)).toBe('refunded')
  })

  it('is given up after a day without an approval, and takes no money later', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    await ageOrder(db, orderId, 60 * 60_000)
    await shop.finishOpenOrders()
    expect(await shop.status(orderId)).toBe('charging')
    await ageOrder(db, orderId, 25 * 60 * 60_000)
    await shop.finishOpenOrders()
    expect(await shop.status(orderId)).toBe('failed')

    shop.server.approve(paypalId)
    expect(await shop.deliver('CHECKOUT.ORDER.APPROVED', { id: paypalId })).toBe(200)
    expect(shop.server.calls.filter((call) => call.endsWith('/capture'))).toEqual([])
    expect(shop.booked()).toEqual([])
  })

  it('is taken by the timer when nobody came back, whatever happens to the orders before it', async () => {
    const shop = open()
    const [gone, unclear, approved] = [await shop.checkout(), await shop.checkout(), await shop.checkout()]
    shop.server.orders.delete(gone.paypalId)
    shop.server.approve(unclear.paypalId)
    shop.server.approve(approved.paypalId)
    shop.server.refuseCapture = (asked) => asked.id === unclear.paypalId ? refusal('DUPLICATE_INVOICE_ID') : undefined
    for (const { orderId } of [gone, unclear, approved]) await ageOrder(db, orderId, 60 * 60_000)
    await shop.finishOpenOrders()
    expect([await shop.status(gone.orderId), await shop.status(unclear.orderId), await shop.status(approved.orderId)]).toEqual(['failed', 'charging', 'paid'])
    expect(console.error).toHaveBeenCalledTimes(1)
  })

  it('is paid in another way after a declined card', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    shop.server.refuseCapture = () => refusal('INSTRUMENT_DECLINED', 422, [{ rel: 'redirect', href: page(paypalId) }])
    await expect(shop.finishOrder(orderId)).resolves.toMatchObject({ kind: 'requires_client_action', clientSecret: page(paypalId) })
    expect(await shop.status(orderId)).toBe('charging')
    shop.server.refuseCapture = () => undefined
    await expect(shop.finishOrder(orderId)).resolves.toMatchObject({ kind: 'settled' })
    expect(await shop.status(orderId)).toBe('paid')
  })

  it('fails when PayPal refuses for good, and the buyer can check out again', async () => {
    const shop = open()
    const first = await shop.checkout()
    shop.server.approve(first.paypalId)
    shop.server.refuseCapture = (asked) => asked.id === first.paypalId ? refusal('PAYER_CANNOT_PAY') : undefined
    await expect(shop.finishOrder(first.orderId)).resolves.toEqual({ kind: 'failed' })
    expect(await shop.status(first.orderId)).toBe('failed')
    const second = await shop.checkout()
    shop.server.approve(second.paypalId)
    await shop.finishOrder(second.orderId)
    expect(await shop.status(second.orderId)).toBe('paid')
    expect(shop.booked()).toEqual([1190n])
  })

  it('finds the same PayPal order after a lost answer', async () => {
    const shop = open()
    shop.server.loseAnswers = 1
    const { orderId, paypalId } = await shop.checkout()
    expect(shop.server.orders.size).toBe(1)
    shop.server.approve(paypalId)
    shop.server.loseAnswers = 1
    await expect(shop.finishOrder(orderId)).resolves.toMatchObject({ kind: 'settled' })
    expect(shop.booked()).toEqual([1190n])
  })

  it.each<[string, (shop: ReturnType<typeof open>, paypalId: string) => void]>([
    ['PayPal refused one request and took the money for another', (shop) => {
      shop.server.refuseCapture = (asked) => { shop.server.capture(asked); return refusal('TRANSACTION_REFUSED') }
    }],
    ['PayPal did not know the order for a moment', (shop, paypalId) => {
      shop.server.capture(shop.server.orders.get(paypalId)!)
      let once = true
      shop.server.onRead = () => { const gone = once ? refusal('INVALID_RESOURCE_ID', 404) : undefined; once = false; return gone }
    }],
  ])('books the money and says so when it comes for an order that had failed: %s', async (_name, happen) => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    happen(shop, paypalId)
    await expect(shop.finishOrder(orderId)).resolves.toEqual({ kind: 'failed' })
    expect([await shop.status(orderId), shop.booked()]).toEqual(['failed', []])
    expect(console.error).not.toHaveBeenCalled()
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(paypalId))).toBe(200)
    expect([await shop.status(orderId), shop.booked()]).toEqual(['failed', [1190n]])
    expect(await countGrantsForOrder(db, orderId)).toBe(0)
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(`Look at order ${orderId}`))
  })

  it.each([['charging', 'paid'], ['failed', 'failed']] as const)('has PayPal send the event again while its order does not show the money of a %s order yet', async (status, then) => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    const stale = structuredClone(shop.server.orders.get(paypalId)!)
    shop.server.capture(shop.server.orders.get(paypalId)!)
    await db.update(order).set({ status }).where(eq(order.id, orderId))
    shop.server.onRead = () => Response.json(stale)
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(paypalId), `WH-again-${status}`)).toBe(500)
    expect([await shop.status(orderId), shop.booked()]).toEqual([status, []])
    shop.server.onRead = () => undefined
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(paypalId), `WH-again-${status}`)).toBe(200)
    expect([await shop.status(orderId), shop.booked()]).toEqual([then, [1190n]])
  })

  it('is delivered later when the delivery failed first', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    shop.fulfillment.setResolveBlobKey(async () => '')
    expect(await shop.deliver('CHECKOUT.ORDER.APPROVED', { id: paypalId })).toBe(500)
    expect(await shop.status(orderId)).toBe('paid')
    expect(await countGrantsForOrder(db, orderId)).toBe(0)
    shop.fulfillment.setResolveBlobKey(async (line) => `blob:${line.id}`)
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(paypalId))).toBe(200)
    expect(await countGrantsForOrder(db, orderId)).toBe(1)
    expect(shop.booked()).toEqual([1190n])
  })

  it('leaves an order alone that is paid in another way', async () => {
    const shop = open()
    const deps = { ...shop.deps, provider: createFakePaymentProvider({ kind: 'requires_client_action', clientSecret: 'pi_secret', providerRef: 'pi_1' }) }
    const { orderId } = await startCheckout(deps, baseCheckoutInput())
    await ageOrder(db, orderId, 3 * 24 * 60 * 60_000)
    await shop.finishOpenOrders()
    expect(await shop.status(orderId)).toBe('charging')
    await expect(settleCheckout(deps, orderId, 'pi_1', 1190, 'USD')).resolves.toMatchObject({ status: 'paid' })
  })

  it('is taken by the timer behind a hundred orders that nobody pays', async () => {
    const shop = open()
    for (let count = 0; count < 101; count += 1) await ageOrder(db, (await shop.checkout()).orderId, 3 * 60 * 60_000)
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    await ageOrder(db, orderId, 60 * 60_000)
    await shop.finishOpenOrders()
    expect(await shop.status(orderId)).toBe('paid')
  }, 60_000)

  it('gives the approval page at the next try after PayPal did not answer', async () => {
    const shop = open()
    const input = baseCheckoutInput()
    shop.server.loseAnswers = 2
    await expect(shop.start(input)).rejects.toThrow('payment failed')
    const { orderId, clientSecret } = await shop.start(input)
    const [paypalId] = [...shop.server.orders.keys()]
    expect([clientSecret, shop.server.orders.size]).toEqual([page(paypalId!), 1])
    shop.server.approve(paypalId!)
    await expect(shop.finishOrder(orderId)).resolves.toMatchObject({ kind: 'settled' })
    await expect(shop.start(input)).resolves.toEqual({ orderId, clientSecret: undefined })
  })

  it('is given up after a day when PayPal never answered', async () => {
    const shop = open()
    shop.server.loseAnswers = 2
    await expect(startCheckout(shop.deps, baseCheckoutInput())).rejects.toThrow('payment failed')
    const [{ id }] = await db.select({ id: order.id }).from(order).where(eq(order.status, 'charging')) as [{ id: string }]
    await ageOrder(db, id, 60 * 60_000)
    await shop.finishOpenOrders()
    expect(await shop.status(id)).toBe('charging')
    await ageOrder(db, id, 25 * 60 * 60_000)
    await shop.finishOpenOrders()
    expect([await shop.status(id), shop.server.orders.size]).toEqual(['failed', 1])
  })

  it('is delivered by the timer when the delivery failed, and then left alone', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    shop.fulfillment.setResolveBlobKey(async () => '')
    await expect(shop.finishOrder(orderId)).rejects.toThrow('fulfillment incomplete')
    shop.fulfillment.setResolveBlobKey(async (line) => `blob:${line.id}`)
    await ageOrder(db, orderId, 60 * 60_000)
    await shop.finishOpenOrders()
    expect([await shop.status(orderId), await countGrantsForOrder(db, orderId), shop.booked()]).toEqual(['paid', 1, [1190n]])
    const asked = shop.server.calls.length
    await shop.finishOpenOrders()
    expect(shop.server.calls).toHaveLength(asked)
  })

  it('has a refund that PayPal holds finished by the timer', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    await shop.finishOrder(orderId)
    shop.server.refundStatus = 'PENDING'
    const all = [{ orderLineId: await lineOf(orderId), qty: 1, amount: 1190n }]
    await expect(shop.refundOrder(orderId, all, 'all')).resolves.toEqual({ kind: 'pending' })
    await pool.query(`UPDATE refund_intent SET created_at = now() - interval '2 days' WHERE order_id = $1`, [orderId])
    await shop.finishOpenOrders()
    expect([await shop.status(orderId), shop.booked()]).toEqual(['paid', [1190n]])
    shop.server.unit(paypalId).payments!.refunds[0]!.status = 'COMPLETED'
    await shop.finishOpenOrders()
    expect([await shop.status(orderId), shop.booked()]).toEqual(['refunded', [1190n, -1190n]])
    expect(shop.server.unit(paypalId).payments!.refunds).toHaveLength(1)
  })

  it.each(['before', 'after'])('records a refund that was made at PayPal %s the shop saw the payment, and sends back the rest', async (when) => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    if (when === 'before') {
      shop.server.capture(shop.server.orders.get(paypalId)!)
      shop.server.refundByHand(paypalId, '1.90')
    }
    await shop.finishOrder(orderId)
    if (when === 'after') shop.server.refundByHand(paypalId, '1.90')
    expect([await shop.status(orderId), shop.booked()]).toEqual(['paid', [1190n]])
    expect(vi.mocked(console.error).mock.calls).toEqual(when === 'before' ? [[expect.stringContaining(`Look at order ${orderId}: PayPal had sent back 190 of 1190 USD`)]] : [])

    const orderLineId = await lineOf(orderId)
    await shop.recordRefund(orderId, [{ orderLineId, qty: 1, amount: 190n }], 'REF1')
    await shop.recordRefund(orderId, [{ orderLineId, qty: 1, amount: 190n }], 'REF1')
    expect([await shop.status(orderId), shop.booked()]).toEqual(['partially_refunded', [1190n, -190n]])
    await shop.refundOrder(orderId, [{ orderLineId, qty: 1, amount: 1000n }], 'rest')
    expect([await shop.status(orderId), shop.booked()]).toEqual(['refunded', [1190n, -190n, -1000n]])
    expect(shop.server.unit(paypalId).payments!.refunds.map((refund) => refund.amount.value)).toEqual(['1.90', '10.00'])
  })

  it('books that the money of a failed order went back', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    shop.server.capture(shop.server.orders.get(paypalId)!)
    await db.update(order).set({ status: 'failed' }).where(eq(order.id, orderId))
    await shop.finishOrder(orderId)
    expect(shop.booked()).toEqual([1190n])
    shop.server.refundByHand(paypalId, '11.90')
    await shop.finishOrder(orderId)
    await shop.finishOrder(orderId)
    expect([await shop.status(orderId), shop.booked()]).toEqual(['failed', [1190n, -1190n]])
  })

  it('is not paid when the money went back before the shop saw it', async () => {
    const shop = open()
    const { orderId, paypalId } = await shop.checkout()
    shop.server.approve(paypalId)
    shop.server.capture(shop.server.orders.get(paypalId)!)
    shop.server.unit(paypalId).payments!.captures[0]!.status = 'REFUNDED'
    await expect(shop.finishOrder(orderId)).resolves.toMatchObject({ kind: 'refunded' })
    expect(await shop.status(orderId)).toBe('failed')
    expect(shop.booked()).toEqual([])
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
    const { recordPurchase } = paypalPurchases({ db, purchaseDeps: config })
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
