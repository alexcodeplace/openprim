// Runs the PayPal example of the README on a database, against a PayPal that keeps its orders.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { type TransactionalDatabase, withTransactionIdentity } from '@openprim/db'
import { appendEntry, ledgerEntries, type LedgerSchema, ledgerSchema } from '@openprim/ledger'
import type { DedupStore, LedgerSeam, WebhookClaim } from '../index.js'
import { PaypalProvider } from './index.js'
import { orders, payments, paypalShop } from './readme-example.js'

type Json = Record<string, unknown>
type Capture = { id: string; status: string; amount: Json }
type PaypalOrder = {
  id: string; status: string; links: Json[]
  purchase_units: Array<{ amount: Json; custom_id: string; invoice_id: string; payments?: { captures: Capture[]; refunds?: Json[] } }>
}

const refusal = (issue: string, status = 422, links: Json[] = []) => Response.json({ name: 'REFUSED', details: [{ issue }], links }, { status })
const page = (id: string) => `https://www.paypal.com/checkoutnow?token=${id}`

/** Repeats its answer for a request ID it knows, and captures an order once. */
function fakePaypal() {
  const known = new Map<string, () => Response>()
  const server = {
    orders: new Map<string, PaypalOrder>(),
    created: 0,
    calls: [] as string[],
    loseNextAnswer: false,
    refuseCapture: (_order: PaypalOrder): Response | undefined => undefined,
    duringCapture: async (_id: string) => {},
    onRead: (_id: string): Response | undefined => undefined,
    captureStatus: 'COMPLETED',
    approve(id: string) { Object.assign(server.orders.get(id)!, { status: 'APPROVED', links: [] }) },
    capture(order: PaypalOrder) {
      const [unit] = order.purchase_units
      unit!.payments = { captures: [{ id: `CAPTURE${order.id}`, status: server.captureStatus, amount: unit!.amount }] }
      order.status = 'COMPLETED'
      return Response.json(order, { status: 201 })
    },
    refund(id: string, status: string, value: string) {
      const paid = server.orders.get(id)!.purchase_units[0]!.payments!
      paid.captures[0]!.status = status
      paid.refunds = [{ id: 'REFUND1', status: 'COMPLETED', amount: { currency_code: 'USD', value } }]
    },
  }
  const answer = (method: string, path: string, requestId: string, body: string): Response => {
    if (path === '/v1/oauth2/token') return Response.json({ access_token: 'token', expires_in: 3600 })
    if (path.includes('/certs/')) return new Response('-----BEGIN PUBLIC KEY-----\nAA==\n-----END PUBLIC KEY-----')
    server.calls.push(`${method} ${path}`)
    if (method === 'POST') {
      const repeated = known.get(requestId)
      if (repeated) return repeated()
    }
    let reply: () => Response
    if (path === '/v2/checkout/orders') {
      server.created += 1
      const id = `ORDER${server.created}`
      const order: PaypalOrder = { id, status: 'PAYER_ACTION_REQUIRED', links: [{ rel: 'payer-action', href: page(id) }], ...JSON.parse(body) }
      server.orders.set(id, order)
      reply = () => Response.json(order)
    } else {
      const order = server.orders.get(path.split('/')[4]!)
      const special = method === 'GET' ? server.onRead(path.split('/')[4]!) : undefined
      if (special) return special
      if (!order) return refusal('INVALID_RESOURCE_ID', 404)
      if (method === 'GET') return Response.json(order)
      const refused = server.refuseCapture(order) ?? (order.purchase_units[0]!.payments && refusal('ORDER_ALREADY_CAPTURED'))
      reply = refused ? () => refused.clone() : () => order.purchase_units[0]!.payments ? Response.json(order) : server.capture(order)
    }
    known.set(requestId, reply)
    return reply()
  }
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    if (pathname.endsWith('/capture')) await server.duringCapture(pathname.split('/')[4]!)
    const response = answer(init?.method ?? 'GET', pathname, new Headers(init?.headers).get('paypal-request-id') ?? '', String(init?.body ?? ''))
    if (server.loseNextAnswer && init?.method === 'POST' && pathname !== '/v1/oauth2/token') {
      server.loseNextAnswer = false
      throw new TypeError('fetch failed')
    }
    return response
  }
  return { server, provider: new PaypalProvider({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher as typeof fetch }) }
}

const client = new PGlite()
const db = withTransactionIdentity(drizzle(client, { schema: ledgerSchema })) as unknown as TransactionalDatabase<LedgerSchema>

beforeAll(async () => {
  await client.exec(`
    CREATE TABLE orders (id text PRIMARY KEY, total bigint NOT NULL, currency text NOT NULL, status text NOT NULL DEFAULT 'waiting');
    CREATE TABLE payments (
      key text PRIMARY KEY, order_id text NOT NULL REFERENCES orders (id), amount bigint NOT NULL, currency text NOT NULL,
      paypal_id text UNIQUE, status text NOT NULL DEFAULT 'waiting', created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX one_waiting_payment ON payments (order_id) WHERE status = 'waiting';
    CREATE TABLE ledger_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delta bigint NOT NULL, currency text, reason text NOT NULL, ref jsonb,
      idempotency_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now()
    );
  `)
}, 60_000)
afterAll(() => client.close())

beforeEach(async () => {
  await client.exec('TRUNCATE orders, payments, ledger_entries')
  // The signature of a webhook has its own tests.
  vi.spyOn(crypto.subtle, 'importKey').mockResolvedValue({} as CryptoKey)
  vi.spyOn(crypto.subtle, 'verify').mockResolvedValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** A shop with two waiting orders of 12.50 USD, "a" and "b". */
async function open() {
  await db.insert(orders).values(['a', 'b'].map((id) => ({ id, total: 1250n, currency: 'USD' })))
  const { server, provider } = fakePaypal()
  const books = { crash: false }
  const ledger = {
    appendEntry: async (tx: never, input: never) => {
      if (books.crash) throw new Error('crash')
      return appendEntry(tx, input)
    },
  } as unknown as LedgerSeam
  const seen = new Set<string>()
  const dedupStore: DedupStore = {
    claim: async (id): Promise<WebhookClaim> => seen.has(id) ? 'processed' : 'won',
    markProcessed: async (id) => { seen.add(id) },
  }
  const shop = paypalShop({ db, ledger, paypal: provider, dedupStore })
  let events = 0
  return {
    ...shop,
    server,
    books,
    /** Starts a payment and returns PayPal's order ID. */
    start: async (orderId: string) => {
      const result = await shop.startPayment(orderId)
      if (result.kind !== 'requires_client_action') throw new Error(`no approval page: ${result.kind}`)
      expect(result.clientSecret).toBe(page(result.providerRef))
      return result.providerRef
    },
    deliver: async (event_type: string, resource: Json) => {
      events += 1
      const headers = {
        'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api-m.paypal.com/v1/notifications/certs/CERT-1',
        'paypal-transmission-id': `t-${events}`, 'paypal-transmission-sig': 'c2ln', 'paypal-transmission-time': new Date().toISOString(),
      }
      const body = JSON.stringify({ id: `WH-${events}`, event_type, resource })
      return (await shop.paypalWebhook(new Request('https://shop.example/webhooks/paypal', { method: 'POST', headers, body }))).status
    },
    status: async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]?.status,
    tries: async (id: string) => (await db.select().from(payments).where(eq(payments.orderId, id)).orderBy(payments.createdAt)).map((row) => row.status),
    booked: async () => (await db.select().from(ledgerEntries)).map((entry) => `${entry.delta} ${entry.currency}`),
  }
}
const captureOf = (id: string) => ({ id: `CAPTURE${id}`, supplementary_data: { related_ids: { order_id: id } } })

describe('the PayPal example of the README', () => {
  it('is the code these tests run', () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
    const [imports, table, flow] = [...read('./readme-example.ts').matchAll(/^ *\/\/ README\n([\s\S]*?)^ *\/\/ README end\n/gm)].map((match) => match[1]!)
    const example = [imports, table, flow!.replace(/^ {2}/gm, '')].join('\n')
      .replace("'../index.js'", "'@openprim/billing'").replace("'./index.js'", "'@openprim/billing/paypal'")
    expect(read('../../README.md')).toContain(`\`\`\`ts\n${example}\`\`\`\n`)
  })

  it('books the money once, whoever finishes the payment', async () => {
    const shop = await open()
    const id = await shop.start('a')
    await expect(shop.finishOrder('a')).resolves.toMatchObject({ kind: 'requires_client_action' })
    shop.server.approve(id)
    const [result, status] = await Promise.all([shop.finishOrder('a'), shop.deliver('CHECKOUT.ORDER.APPROVED', { id }), shop.finishOpenPayments()])
    expect(result).toMatchObject({ kind: 'settled', amount: 1250n, currency: 'USD' })
    expect(status).toBe(200)
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(id))).toBe(200)
    expect(await shop.status('a')).toBe('paid')
    expect(await shop.tries('a')).toEqual(['paid'])
    expect(await shop.booked()).toEqual(['1250 USD'])
    await expect(shop.startPayment('a')).rejects.toThrow('not waiting')
  })

  it('takes the money from the webhook alone', async () => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.captureStatus = 'PENDING'
    shop.server.approve(id)
    await shop.deliver('CHECKOUT.ORDER.APPROVED', { id })
    expect(await shop.status('a')).toBe('waiting')
    await expect(shop.startPayment('a')).resolves.toMatchObject({ kind: 'pending' })
    shop.server.orders.get(id)!.purchase_units[0]!.payments!.captures[0]!.status = 'COMPLETED'
    await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(id))
    expect(await shop.status('a')).toBe('paid')
  })

  it.each([
    ['PayPal does not have any more', (shop: Awaited<ReturnType<typeof open>>, id: string) => { shop.server.orders.delete(id) }],
    ['PayPal cancelled', (shop, id) => { shop.server.orders.get(id)!.status = 'VOIDED' }],
    ['PayPal refuses for good', (shop, id) => { shop.server.refuseCapture = (order) => order.id === id ? refusal('PAYER_CANNOT_PAY') : undefined }],
  ] satisfies Array<[string, (shop: Awaited<ReturnType<typeof open>>, id: string) => void]>)('the timer finishes the others and forgets a payment that %s', async (_name, end) => {
    const shop = await open()
    const [a, b] = [await shop.start('a'), await shop.start('b')]
    shop.server.approve(a)
    shop.server.approve(b)
    end(shop, a)
    await shop.finishOpenPayments()
    expect(await shop.status('b')).toBe('paid')
    expect([await shop.status('a'), await shop.tries('a')]).toEqual(['waiting', ['failed']])
    shop.server.calls.length = 0
    await shop.finishOpenPayments()
    expect(shop.server.calls).toEqual([])
  })

  it('the timer reports a payment it cannot finish, keeps it and goes on', async () => {
    const shop = await open()
    const [a, b] = [await shop.start('a'), await shop.start('b')]
    shop.server.approve(a)
    shop.server.approve(b)
    shop.server.refuseCapture = (order) => order.id === a ? refusal('DUPLICATE_INVOICE_ID') : undefined
    await shop.finishOpenPayments()
    expect(await shop.status('b')).toBe('paid')
    expect(await shop.tries('a')).toEqual(['waiting'])
    expect(console.error).toHaveBeenCalledTimes(1)
  })

  it('the timer gives up on a payment after a month and says so once, and money that comes later still counts', async () => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.captureStatus = 'PENDING'
    shop.server.approve(id)
    await shop.finishOrder('a')
    await db.update(payments).set({ createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) })
    await shop.finishOpenPayments()
    expect(console.error).toHaveBeenCalledTimes(1)
    shop.server.calls.length = 0
    await shop.finishOpenPayments()
    expect(shop.server.calls).toEqual([])
    expect(console.error).toHaveBeenCalledTimes(1)

    shop.server.orders.get(id)!.purchase_units[0]!.payments!.captures[0]!.status = 'COMPLETED'
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(id))).toBe(200)
    expect([await shop.status('a'), await shop.booked()]).toEqual(['paid', ['1250 USD']])
  })

  it('finds the same PayPal order again after a lost answer', async () => {
    const shop = await open()
    shop.server.loseNextAnswer = true
    await expect(shop.startPayment('a')).rejects.toThrow('fetch failed')
    await shop.finishOpenPayments()
    expect(await shop.start('a')).toBe('ORDER1')
    expect(shop.server.created).toBe(1)
    expect(await shop.tries('a')).toEqual(['waiting'])
  })

  it('gives the same page to a buyer who clicks twice, or cancels and clicks again', async () => {
    const shop = await open()
    expect(await Promise.all([shop.start('a'), shop.start('a')])).toEqual(['ORDER1', 'ORDER1'])
    expect(await shop.start('a')).toBe('ORDER1')
    expect(shop.server.created).toBe(1)
  })

  it('starts another payment when the approval ran out, and never collects the old one', async () => {
    const shop = await open()
    const old = await shop.start('a')
    const { custom_id: key } = shop.server.orders.get(old)!.purchase_units[0]!
    shop.server.orders.get(old)!.status = 'VOIDED'
    await shop.deliver('CHECKOUT.PAYMENT-APPROVAL.REVERSED', { order_id: old })
    expect(await shop.tries('a')).toEqual(['failed'])
    const next = await shop.start('a')
    expect(next).not.toBe(old)
    expect(shop.server.orders.get(next)!.purchase_units[0]!.custom_id).not.toBe(key)

    shop.server.approve(old)
    await shop.deliver('CHECKOUT.ORDER.APPROVED', { id: old })
    await shop.finishOpenPayments()
    expect(await shop.booked()).toEqual([])
    shop.server.approve(next)
    await shop.finishOrder('a')
    expect(await shop.status('a')).toBe('paid')
    expect(await shop.booked()).toEqual(['1250 USD'])
  })

  it('starts another payment when the total changed', async () => {
    const shop = await open()
    const old = await shop.start('a')
    await db.update(orders).set({ total: 9900n }).where(eq(orders.id, 'a'))
    shop.server.approve(old)
    await shop.deliver('CHECKOUT.ORDER.APPROVED', { id: old })
    expect([await shop.status('a'), await shop.booked()]).toEqual(['waiting', []])
    const next = await shop.start('a')
    expect(shop.server.orders.get(next)!.purchase_units[0]!.amount).toEqual({ currency_code: 'USD', value: '99.00' })
  })

  it('the timer finishes a payment after a crash between the capture and the booking', async () => {
    const shop = await open()
    shop.server.approve(await shop.start('a'))
    shop.books.crash = true
    await expect(shop.finishOrder('a')).rejects.toThrow('crash')
    expect([await shop.status('a'), await shop.tries('a'), await shop.booked()]).toEqual(['waiting', ['waiting'], []])
    shop.books.crash = false
    await shop.finishOpenPayments()
    expect([await shop.status('a'), await shop.tries('a'), await shop.booked()]).toEqual(['paid', ['paid'], ['1250 USD']])
  })

  it('does not mark an order paid that was refunded before the shop saw the payment', async () => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.approve(id)
    shop.server.capture(shop.server.orders.get(id)!)
    shop.server.refund(id, 'REFUNDED', '12.50')
    await shop.finishOpenPayments()
    expect([await shop.status('a'), await shop.tries('a'), await shop.booked()]).toEqual(['waiting', ['refunded'], []])
  })

  it('tells how much of a payment was refunded in part', async () => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.approve(id)
    shop.server.capture(shop.server.orders.get(id)!)
    shop.server.refund(id, 'PARTIALLY_REFUNDED', '2.50')
    await expect(shop.finishOrder('a')).resolves.toMatchObject({ kind: 'settled', amount: 1250n, refundedAmount: 250n })
    expect(await shop.status('a')).toBe('paid')
    expect(await shop.booked()).toEqual(['1250 USD', '-250 USD'])
  })

  it('ends a payment that PayPal held and then denied', async () => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.captureStatus = 'PENDING'
    shop.server.approve(id)
    await expect(shop.finishOrder('a')).resolves.toMatchObject({ kind: 'pending' })
    shop.server.orders.get(id)!.purchase_units[0]!.payments!.captures[0]!.status = 'DENIED'
    expect(await shop.deliver('PAYMENT.CAPTURE.DENIED', captureOf(id))).toBe(200)
    expect([await shop.status('a'), await shop.tries('a'), await shop.booked()]).toEqual(['waiting', ['failed'], []])
    expect(await shop.start('a')).not.toBe(id)
  })

  it('books the money and asks for a look when the order changed during the capture', async () => {
    const shop = await open()
    shop.server.approve(await shop.start('a'))
    shop.server.duringCapture = async () => { await db.update(orders).set({ total: 9900n }).where(eq(orders.id, 'a')) }
    await expect(shop.finishOrder('a')).resolves.toMatchObject({ kind: 'settled', amount: 1250n })
    expect([await shop.status('a'), await shop.tries('a'), await shop.booked()]).toEqual(['waiting', ['review'], ['1250 USD']])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Look at payment'))
    await expect(shop.startPayment('a')).rejects.toThrow('not waiting')
    expect(shop.server.created).toBe(1)
  })

  it('books the money and takes no more when the order changed during the capture and the buyer started again', async () => {
    const shop = await open()
    const old = await shop.start('a')
    shop.server.approve(old)
    let next = ''
    shop.server.duringCapture = async (id) => {
      if (id !== old || next) return
      await db.update(orders).set({ total: 9900n }).where(eq(orders.id, 'a'))
      next = 'starting'
      next = await shop.start('a')
    }
    expect(await shop.deliver('CHECKOUT.ORDER.APPROVED', { id: old })).toBe(200)
    expect([await shop.tries('a'), await shop.booked()]).toEqual([['review', 'waiting'], ['1250 USD']])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Look at payment'))
    shop.server.approve(next)
    await shop.finishOrder('a')
    expect(shop.server.orders.get(next)!.purchase_units[0]!.payments).toBeUndefined()
  })

  it.each<[string, (shop: Awaited<ReturnType<typeof open>>, id: string) => void]>([
    ['PayPal refused one request and took the money for another', (shop) => {
      shop.server.refuseCapture = (order) => { shop.server.capture(order); return refusal('TRANSACTION_REFUSED') }
    }],
    ['PayPal did not know the order for a moment', (shop, id) => {
      shop.server.capture(shop.server.orders.get(id)!)
      let once = true
      shop.server.onRead = () => { const gone = once ? refusal('INVALID_RESOURCE_ID', 404) : undefined; once = false; return gone }
    }],
  ])('counts the money of a payment it had given up: %s', async (_name, happen) => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.approve(id)
    happen(shop, id)
    await shop.finishOpenPayments()
    expect([await shop.status('a'), await shop.tries('a')]).toEqual(['waiting', ['failed']])
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(id))).toBe(200)
    expect([await shop.status('a'), await shop.tries('a'), await shop.booked()]).toEqual(['paid', ['paid'], ['1250 USD']])
  })

  it.each(['waiting', 'failed'])('has PayPal send the event again while its order does not show the money of a %s payment yet', async (status) => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.approve(id)
    const stale = structuredClone(shop.server.orders.get(id)!)
    shop.server.capture(shop.server.orders.get(id)!)
    await db.update(payments).set({ status })
    shop.server.onRead = () => Response.json(stale)
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(id))).toBe(500)
    expect([await shop.status('a'), await shop.booked()]).toEqual(['waiting', []])
    shop.server.onRead = () => undefined
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(id))).toBe(200)
    expect([await shop.status('a'), await shop.tries('a'), await shop.booked()]).toEqual(['paid', ['paid'], ['1250 USD']])
  })

  it('books both and asks for a look when the money of two attempts comes', async () => {
    const shop = await open()
    const first = await shop.start('a')
    shop.server.approve(first)
    shop.server.refuseCapture = (order) => { if (order.id !== first) return undefined; shop.server.capture(order); return refusal('TRANSACTION_REFUSED') }
    await shop.finishOrder('a')
    const second = await shop.start('a')
    shop.server.approve(second)
    await shop.finishOrder('a')
    await expect(shop.startPayment('a')).rejects.toThrow('not waiting')
    expect(await shop.tries('a')).toEqual(['failed', 'paid'])
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(first))).toBe(200)
    expect([await shop.status('a'), await shop.tries('a'), await shop.booked()]).toEqual(['paid', ['review', 'paid'], ['1250 USD', '1250 USD']])
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Look at payment'))
  })

  it.each([
    ['cancelled', { status: 'cancelled' }],
    ['changed', { total: 9900n }],
  ])('the timer finds the money of an order that was %s after PayPal took it, and says so once', async (_name, change) => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.approve(id)
    shop.server.capture(shop.server.orders.get(id)!)
    await db.update(orders).set(change).where(eq(orders.id, 'a'))
    await shop.finishOpenPayments()
    await shop.finishOpenPayments()
    expect([await shop.tries('a'), await shop.booked()]).toEqual([['review'], ['1250 USD']])
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Look at payment'))
  })

  it('the timer closes the payment of a cancelled order without a word when no money came', async () => {
    const shop = await open()
    const [a, b] = [await shop.start('a'), await shop.start('b')]
    shop.server.approve(b)
    await db.update(orders).set({ status: 'cancelled' })
    await shop.finishOpenPayments()
    expect([await shop.tries('a'), await shop.tries('b')]).toEqual([['failed'], ['failed']])
    expect(shop.server.calls.filter((call) => call.endsWith('/capture'))).toEqual([])
    expect(console.error).not.toHaveBeenCalled()
    expect(a).not.toBe(b)
  })

  it('books the money and says so when it comes for an order that does not wait any more', async () => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.captureStatus = 'PENDING'
    shop.server.approve(id)
    await shop.finishOrder('a')
    await db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, 'a'))
    shop.server.orders.get(id)!.purchase_units[0]!.payments!.captures[0]!.status = 'COMPLETED'
    expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(id))).toBe(200)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Look at payment'))
    expect([await shop.status('a'), await shop.tries('a'), await shop.booked()]).toEqual(['cancelled', ['review'], ['1250 USD']])
  })

  it('takes no money for an order that was cancelled before the buyer approved', async () => {
    const shop = await open()
    const id = await shop.start('a')
    await db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, 'a'))
    shop.server.approve(id)
    await shop.deliver('CHECKOUT.ORDER.APPROVED', { id })
    await shop.finishOpenPayments()
    expect(shop.server.calls.filter((call) => call.endsWith('/capture'))).toEqual([])
  })

  it('leaves a refunded order as it is when PayPal reports the capture again', async () => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.approve(id)
    await shop.finishOrder('a')
    await db.update(orders).set({ status: 'refunded' }).where(eq(orders.id, 'a'))
    shop.server.refund(id, 'REFUNDED', '12.50')
    await shop.deliver('PAYMENT.CAPTURE.COMPLETED', captureOf(id))
    expect([await shop.status('a'), await shop.booked()]).toEqual(['refunded', ['1250 USD']])
  })

  it('settles when the buyer picks another way to pay after a declined one', async () => {
    const shop = await open()
    const id = await shop.start('a')
    shop.server.approve(id)
    shop.server.refuseCapture = (order) => refusal('INSTRUMENT_DECLINED', 422, [{ rel: 'redirect', href: page(order.id) }])
    await expect(shop.finishOrder('a')).resolves.toMatchObject({ kind: 'requires_client_action', clientSecret: page(id) })
    shop.server.refuseCapture = () => undefined
    await expect(shop.finishOrder('a')).resolves.toMatchObject({ kind: 'settled' })
    expect(await shop.status('a')).toBe('paid')
  })

  it('compares amount and currency before it books', async () => {
    const shop = await open()
    const id = await shop.start('a')
    const { custom_id } = shop.server.orders.get(id)!.purchase_units[0]!
    const other = { ...captureOf('ORDER9'), status: 'COMPLETED', custom_id, invoice_id: custom_id }
    for (const amount of [{ currency_code: 'USD', value: '0.01' }, { currency_code: 'EUR', value: '12.50' }]) {
      expect(await shop.deliver('PAYMENT.CAPTURE.COMPLETED', { ...other, amount })).toBe(200)
    }
    expect([await shop.status('a'), await shop.booked()]).toEqual(['waiting', []])
    shop.server.approve(id)
    await shop.finishOrder('a')
    expect([await shop.status('a'), await shop.booked()]).toEqual(['paid', ['1250 USD']])
  })
})
