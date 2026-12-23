// Messages about the payments of a subscription, signed as PayPal signs them, and a PayPal that answers the lookups.
import { crc32 } from 'node:zlib'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { type TransactionalDatabase, withTransactionIdentity } from '@openprim/db'
import { appendEntry, ledgerEntries, type LedgerSchema, ledgerSchema } from '@openprim/ledger'
import { memoryDedupStore } from '../dedup-store.test-support.js'
import { confirmRefund, confirmSettlement, ingestWebhook, type LedgerSeam, type ProviderEvent, type SettlementPreflight } from '../index.js'
import { PaypalProvider } from './index.js'

type Json = Record<string, unknown>

const SUBSCRIPTION = 'I-BW452GLLEP1G'
const { privateKey, publicKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const base64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64')
const certificate = `-----BEGIN PUBLIC KEY-----\n${base64(await crypto.subtle.exportKey('spki', publicKey))}\n-----END PUBLIC KEY-----`

let deliveries = 0
async function sign(body: string, over: { id?: string; time?: string; certificate?: string } = {}): Promise<Headers> {
  const { id = `delivery-${++deliveries}`, time = new Date().toISOString() } = over
  const signed = new TextEncoder().encode(`${id}|${time}|WH1|${crc32(body)}`)
  return new Headers({
    'paypal-auth-algo': 'SHA256withRSA',
    'paypal-cert-url': over.certificate ?? 'https://api.paypal.com/v1/notifications/certs/CERT-1',
    'paypal-transmission-id': id,
    'paypal-transmission-time': time,
    'paypal-transmission-sig': base64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, signed)),
  })
}

const sale = (over: Json = {}): Json => ({
  id: 'SALE1', state: 'completed', amount: { total: '12.00', currency: 'USD' }, billing_agreement_id: SUBSCRIPTION,
  create_time: '2026-07-04T10:00:00Z', ...over,
})
const refund = (over: Json = {}): Json => ({
  id: 'REFUND1', state: 'completed', amount: { total: '3.25', currency: 'USD' }, sale_id: 'SALE1', create_time: '2026-08-02T10:00:00Z', ...over,
})
const paid = (resource: Json = sale(), id = 'WH-PAID') => JSON.stringify({ id, event_type: 'PAYMENT.SALE.COMPLETED', resource })
/** PayPal's message about a refund names the payment, but not its subscription. */
const refunded = (resource: Json = refund(), id = 'WH-REFUNDED') => JSON.stringify({ id, event_type: 'PAYMENT.SALE.REFUNDED', resource })

/** What PayPal's API has. `listed` are the IDs in the list of the subscription's payments. A function answers in its own way. */
function paypal(resources: { sales?: Json[]; refunds?: Json[]; listed?: string[]; answer?: () => Response } = {}) {
  const { sales = [sale()], refunds = [refund()] } = resources
  const reads: string[] = []
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input))
    if (pathname === '/v1/oauth2/token') return Response.json({ access_token: 'token', expires_in: 3600 })
    if (pathname.includes('/certs/')) return new Response(certificate)
    reads.push(pathname)
    if (resources.answer) return resources.answer()
    if (pathname.endsWith('/transactions')) {
      return Response.json({ transactions: (resources.listed ?? []).map((id) => ({
        id, status: 'COMPLETED', time: '2026-07-04T10:00:00Z', amount_with_breakdown: { gross_amount: { currency_code: 'USD', value: '12.00' } },
      })) })
    }
    const [, , , kind, id] = pathname.split('/')
    const found = (kind === 'sale' ? sales : kind === 'refund' ? refunds : []).find((each) => each.id === id)
    return found ? Response.json(found) : Response.json({ name: 'INVALID_RESOURCE_ID' }, { status: 404 })
  })
  const provider = new PaypalProvider({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher as typeof fetch })
  const parse = async (body: string) => provider.parseWebhook(body, await sign(body))
  return { provider, parse, reads, resources }
}

/** An app that takes webhooks. `booked` has the calls to the ledger, `seen` what `dispatch` got. */
function app(provider: PaypalProvider, settlementPreflight?: SettlementPreflight) {
  const booked: Array<{ key: string; delta: bigint }> = []
  const seen: ProviderEvent[] = []
  const deps = {
    provider, db: {} as never, dedupStore: memoryDedupStore(),
    ledger: { appendEntry: Object.assign(
      async (_db: unknown, { key, delta }: { key: string; delta: bigint }) => { booked.push({ key, delta }); return { inserted: true, id: key } },
      { knowsSameAs: true },
    ) },
    dispatch: async (event: ProviderEvent) => { seen.push(event) },
    ...(settlementPreflight ? { settlementPreflight } : {}),
  }
  const deliver = async (body: string, headers?: Headers) =>
    (await ingestWebhook(new Request('https://shop.example/paypal', { method: 'POST', headers: headers ?? await sign(body), body }), deps)).status
  return { deliver, booked, seen, deps }
}

describe('a payment of a subscription', () => {
  it('is reported as PayPal has it, and the message only says which one it is', async () => {
    const { parse, reads } = paypal()
    const event = await parse(paid({ id: 'SALE1', state: 'completed', amount: { total: '99.00', currency: 'EUR' } }))
    expect(event).toMatchObject({
      eventId: 'WH-PAID', kind: 'settlement', chargeKey: 'SALE1', providerRef: 'SALE1', amount: 1200, amountMinor: 1200n, currency: 'USD',
      subscriptionId: SUBSCRIPTION, period: '2026-07', paidAt: '2026-07-04T10:00:00.000Z',
    })
    expect(reads).toEqual(['/v1/payments/sale/SALE1'])
  })

  it.each(['partially_refunded', 'refunded'])('is still reported in full when it is %s by now', async (state) => {
    await expect(paypal({ sales: [sale({ state })] }).parse(paid())).resolves.toMatchObject({ kind: 'settlement', amount: 1200 })
  })

  it.each([
    ['PayPal has no such payment', { sales: [] }],
    ['PayPal has not completed it', { sales: [sale({ state: 'pending' })] }],
    ['PayPal has it for another subscription', { sales: [sale({ billing_agreement_id: 'I-OTHER1234567' })] }],
    ['PayPal leaves out the subscription, and does not list the payment for it', { sales: [sale({ billing_agreement_id: undefined })], listed: ['SALE2'] }],
    ['PayPal has no amount', { sales: [sale({ amount: undefined })] }],
    ['PayPal has an amount of zero', { sales: [sale({ amount: { total: '0.00', currency: 'USD' } })] }],
    ['PayPal is down', { answer: () => new Response('', { status: 503 }) }],
    ['PayPal answers with another payment', { answer: () => Response.json(sale({ id: 'SALE2' })) }],
  ])('is not settled when %s, and PayPal sends the message again', async (_name, resources) => {
    const { provider } = paypal(resources)
    const { deliver, booked, seen } = app(provider)
    expect(await deliver(paid())).toBe(500)
    expect([booked, seen]).toEqual([[], []])
  })

  it('is settled when PayPal leaves out the subscription, and lists the payment for it', async () => {
    const { provider, reads } = paypal({ sales: [sale({ billing_agreement_id: undefined })], listed: ['SALE1'] })
    const { deliver, booked, seen } = app(provider)
    expect(await deliver(paid())).toBe(200)
    expect(reads).toEqual(['/v1/payments/sale/SALE1', `/v1/billing/subscriptions/${SUBSCRIPTION}/transactions`])
    expect(booked).toEqual([{ key: 'charge:SALE1', delta: 1200n }])
    expect(seen).toMatchObject([{ kind: 'settlement', chargeKey: 'SALE1', subscriptionId: SUBSCRIPTION }])
  })

  it.each<[string, (event: Parameters<SettlementPreflight>[0]) => boolean]>([
    ['chargeKey, which has the subscription and the month there', ({ chargeKey }) => chargeKey === `${SUBSCRIPTION}:2026-07`],
    ['subscriptionId', ({ subscriptionId }) => subscriptionId === SUBSCRIPTION],
  ])('is settled when settlementPreflight finds the subscription by %s', async (_name, isKnown) => {
    const { deliver, booked, seen } = app(paypal().provider, async (event) => isKnown(event) ? 'accept' : 'reject')
    expect(await deliver(paid())).toBe(200)
    expect(booked).toEqual([{ key: 'charge:SALE1', delta: 1200n }])
    expect(seen).toMatchObject([{ kind: 'settlement', chargeKey: 'SALE1' }])
  })

  it('is settled by a later message when PayPal could not be reached at first', async () => {
    const { provider, resources } = paypal({ answer: () => { throw new TypeError('fetch failed') } })
    const { deliver, booked, seen } = app(provider)
    expect(await deliver(paid())).toBe(500)
    delete resources.answer
    expect(await deliver(paid())).toBe(200)
    expect([booked.length, seen.length]).toEqual([1, 1])
  })

  it('that PayPal refused is passed on, and nothing is booked', async () => {
    const { deliver, booked, seen } = app(paypal({ sales: [sale({ state: 'denied' })] }).provider)
    expect(await deliver(paid())).toBe(200)
    expect(booked).toEqual([])
    expect(seen).toMatchObject([{ kind: 'other' }])
  })

  it.each(['../../v2/payments/captures/CAPTURE1', 'SALE1?x=1', 'SALE1/refund', 'x'.repeat(129)])('is not looked up under the ID %s', async (id) => {
    const { provider, reads } = paypal()
    expect(await app(provider).deliver(paid(sale({ id })))).toBe(500)
    expect(reads).toEqual([])
  })
})

describe('a refund of a subscription payment', () => {
  const expected = { eventId: 'WH-REFUNDED', kind: 'refund', chargeKey: 'SALE1', refundKey: 'refund:SALE1:REFUND1', providerChargeId: 'SALE1', providerRef: 'REFUND1', amount: 325, currency: 'USD', subscriptionId: SUBSCRIPTION }

  it.each([
    ['names only the payment', refund()],
    ['names the subscription and no period', refund({ billing_agreement_id: SUBSCRIPTION })],
    ['has another amount', refund({ amount: { total: '12.00', currency: 'EUR' } })],
    ['has the amount with a minus', refund({ amount: { total: '-3.25', currency: 'USD' } })],
  ])('is reported as PayPal has it when the message %s', async (_name, resource) => {
    const { parse, reads } = paypal()
    expect(await parse(refunded(resource))).toMatchObject(expected)
    expect(reads).toEqual(['/v1/payments/refund/REFUND1', '/v1/payments/sale/SALE1'])
  })

  it('may have a minus in the answer of PayPal, too', async () => {
    await expect(paypal({ refunds: [refund({ amount: { total: '-3.25', currency: 'USD' } })] }).parse(refunded())).resolves.toMatchObject(expected)
  })

  it.each([
    ['has no such refund', { refunds: [] }],
    ['has not completed it', { refunds: [refund({ state: 'pending' })] }],
    ['has it for a payment it does not have', { sales: [] }],
  ])('is not reported while PayPal %s, and PayPal sends the message again', async (_name, resources) => {
    const { deliver, seen } = app(paypal(resources).provider)
    expect(await deliver(refunded())).toBe(500)
    expect(seen).toEqual([])
  })

  it.each(['failed', 'cancelled'])('that is %s is passed on as another event', async (state) => {
    await expect(paypal({ refunds: [refund({ state })] }).parse(refunded())).resolves.toMatchObject({ kind: 'other' })
  })
})

describe('a message', () => {
  const DAY = 24 * 60 * 60_000
  const body = paid()
  const deliverAt = async (offset: number) => app(paypal().provider).deliver(body, await sign(body, { time: new Date(Date.now() + offset).toISOString() }))

  it.each([['now', 0], ['three days ago', -3 * DAY - 60_000], ['a few minutes from now', 5 * 60_000]])('that was sent %s is taken', async (_name, offset) => {
    expect(await deliverAt(offset)).toBe(200)
  })

  it.each([['five days ago', -5 * DAY], ['tomorrow', DAY]])('that was sent %s is refused', async (_name, offset) => {
    expect(await deliverAt(offset)).toBe(400)
  })

  it('without a time is refused', async () => {
    expect(await app(paypal().provider).deliver(body, await sign(body, { time: 'yesterday' }))).toBe(400)
  })

  it.each([
    'https://certs.example/v1/notifications/certs/CERT-1',
    'http://api.paypal.com/v1/notifications/certs/CERT-1',
    'https://api.paypal.com:8443/v1/notifications/certs/CERT-1',
    'https://www.paypal.com/page?next=/v1/notifications/certs/CERT-1',
    'https://api.paypal.com/v1/notifications/certs/../../page/CERT-1',
    'https://www.paypal.com/v1/notifications/certs/CERT-1',
    'https://api.paypal.com/v1/notifications/certs/',
    'https://api.paypal.com/v1/notifications/certs/page/CERT-1',
    'https://api.paypal.com/v1/notifications/certs/CERT-1?page=1',
  ])('is refused when its certificate is at %s', async (certificate) => {
    const { provider } = paypal()
    expect(await app(provider).deliver(body, await sign(body, { certificate }))).toBe(400)
  })

  it.each(['api', 'api-m', 'api.sandbox', 'api-m.sandbox'])('is taken when its certificate is at %s.paypal.com', async (host) => {
    const certificate = `https://${host}.paypal.com/v1/notifications/certs/CERT-360caa42-fca2a594-a5cafa77`
    expect(await app(paypal().provider).deliver(body, await sign(body, { certificate }))).toBe(200)
  })

  it('is taken again after a failure, and once it was handled its delivery belongs to it', async () => {
    const { provider, resources } = paypal({ answer: () => new Response('', { status: 503 }) })
    const { deliver, seen } = app(provider)
    const headers = await sign(body, { id: 'delivery-a' })
    expect(await deliver(body, headers)).toBe(500)
    delete resources.answer
    expect(await deliver(body, headers)).toBe(200)
    expect(await deliver(body, headers)).toBe(200)

    const other = JSON.stringify({ id: 'WH-OTHER', event_type: 'BILLING.SUBSCRIPTION.ACTIVATED', resource: { id: SUBSCRIPTION } })
    expect(await deliver(other, await sign(other, { id: 'delivery-a' }))).toBe(400)
    expect(seen).toHaveLength(1)
    expect(await deliver(other)).toBe(200)
    expect(seen).toMatchObject([{ kind: 'settlement' }, { kind: 'other', eventId: 'WH-OTHER' }])
  })

  it('is not taken when the address of its certificate leads to another one', async () => {
    const fetched: string[] = []
    const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
      fetched.push(String(input))
      if (init?.redirect !== 'manual') return new Response(certificate)
      return new Response(null, { status: 302, headers: { location: 'https://certs.example/CERT-1' } })
    }
    const provider = new PaypalProvider({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher as typeof fetch })
    expect(await app(provider).deliver(body)).toBe(500)
    expect(fetched).toEqual(['https://api.paypal.com/v1/notifications/certs/CERT-1'])
  })
})

describe('the ledger', () => {
  const client = new PGlite()
  const db = withTransactionIdentity(drizzle(client, { schema: ledgerSchema })) as unknown as TransactionalDatabase<LedgerSchema>
  const bag = { ledger: { appendEntry: appendEntry as LedgerSeam['appendEntry'] }, db }
  beforeAll(async () => {
    await client.exec(`CREATE TABLE ledger_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delta bigint NOT NULL, currency text, reason text NOT NULL, ref jsonb,
      idempotency_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now()
    )`)
    return () => client.close()
  }, 60_000)
  beforeEach(async () => { await client.exec('TRUNCATE ledger_entries') })

  const deltas = async () => (await db.select({ delta: ledgerEntries.delta }).from(ledgerEntries)).map(({ delta }) => delta).sort()
  /** Books what the messages report, as an app does. */
  const deliver = async (server: ReturnType<typeof paypal>, ...bodies: string[]) => {
    const deps = { provider: server.provider, dedupStore: memoryDedupStore(), ...bag, dispatch: async (event: ProviderEvent) => {
      if (event.kind === 'refund') await confirmRefund(event.refundKey, event, bag)
    } }
    for (const body of bodies) {
      const response = await ingestWebhook(new Request('https://shop.example/paypal', { method: 'POST', headers: await sign(body), body }), deps)
      expect(response.status).toBe(200)
    }
  }
  /** An entry as version 0.4.0 made it. */
  const earlier = (key: string, delta: bigint, createdAt: string) =>
    db.insert(ledgerEntries).values({ idempotencyKey: key, delta, currency: 'USD', reason: 'earlier', createdAt: new Date(createdAt) })
  const monthly = `charge:${SUBSCRIPTION}%3A2026-07`

  it('has every payment of a subscription, also when there are several in a month', async () => {
    const weekly = ['04', '11', '18'].map((day) => sale({ id: `SALE${day}`, create_time: `2026-07-${day}T10:00:00Z` }))
    await deliver(paypal({ sales: weekly }), ...weekly.map((each) => paid(each, `WH-${String(each.id)}`)))
    expect(await deltas()).toEqual([1200n, 1200n, 1200n])
  })

  it('has a payment once when PayPal sends two messages about it', async () => {
    await deliver(paypal(), paid(), paid(sale(), 'WH-PAID-2'))
    expect(await deltas()).toEqual([1200n])
  })

  it('keeps the entry that an earlier version made for the same payment', async () => {
    await earlier(monthly, 1200n, '2026-07-04T10:00:03Z')
    await deliver(paypal(), paid())
    expect(await deltas()).toEqual([1200n])
  })

  it('takes the clock of the database to be a little off', async () => {
    await earlier(monthly, 1200n, '2026-07-04T09:58:00Z')
    await deliver(paypal(), paid())
    expect(await deltas()).toEqual([1200n])
  })

  it.each([
    ['an earlier payment', '2026-07-01T10:00:03Z', 1200n],
    ['another amount', '2026-07-04T10:00:03Z', 900n],
  ])('gets the payment when the earlier version made its entry of the month for %s', async (_name, createdAt, delta) => {
    await earlier(monthly, delta, createdAt)
    await deliver(paypal(), paid())
    expect(await deltas()).toEqual([1200n, delta].sort())
  })

  it('gets a missing payment from PayPal\'s list, next to the entry of the month that an earlier version made', async () => {
    await earlier(monthly, 1200n, '2026-07-04T10:00:03Z')
    const time = (day: string) => `2026-07-${day}T10:00:00Z`
    const fetcher = async (input: RequestInfo | URL) => String(input).endsWith('/v1/oauth2/token')
      ? Response.json({ access_token: 'token' })
      : Response.json({ transactions: ['04', '11'].map((day) => ({
        id: `SALE${day}`, status: 'COMPLETED', time: time(day), amount_with_breakdown: { gross_amount: { currency_code: 'USD', value: '12.00' } },
      })) })
    const provider = new PaypalProvider({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher as typeof fetch })
    const bookMissing = async () => {
      const payments = await provider.listSubscriptionTransactions({ subscriptionId: SUBSCRIPTION, startAt: time('01'), endAt: time('31') })
      for (const { id, at, gross } of payments) {
        await confirmSettlement(id, {
          amount: Number(gross.amountMinor), currency: gross.currency,
          providerRef: id, subscriptionId: SUBSCRIPTION, period: at.slice(0, 7), paidAt: at,
        }, bag)
      }
    }
    await bookMissing()
    await bookMissing()
    expect(await deltas()).toEqual([1200n, 1200n])
  })

  describe('a refund that the app books with the answer of refundSale and with the message', () => {
    /** Books the answer. `own` is an app that keeps using the key it sent. */
    const answer = async (chargeKey = 'SALE1', own = false) => {
      const response = () => Response.json({ id: 'REFUND1', state: 'completed', sale_id: 'SALE1', amount: { total: '3.25', currency: 'USD' } }, { status: 201 })
      const request = { providerChargeId: 'SALE1', amountMinor: 325n, currency: 'USD', refundKey: 'staff-1' }
      const result = await paypal({ answer: response }).provider.refundSale(request)
      if (result.kind !== 'confirmed') throw new Error(result.kind)
      await confirmRefund((own ? undefined : result.refundKey) ?? request.refundKey, {
        chargeKey, amount: Number(result.amountMinor), currency: result.currency,
        providerRef: result.providerRefundId, providerChargeId: request.providerChargeId, requestKey: request.refundKey,
      }, bag)
    }
    const message = () => deliver(paypal(), refunded())
    const month = `${SUBSCRIPTION}:2026-07`

    it.each([
      ['the answer first', [answer, message]],
      ['the message first', [message, answer]],
      ['both twice', [message, answer, answer, message]],
    ])('is there once with %s', async (_name, steps) => {
      for (const step of steps) await step()
      expect(await deltas()).toEqual([-325n])
    })

    it.each([
      ['the month, and then the message', `refund:${SUBSCRIPTION}%3A2026-07:REFUND1`, message],
      ['the month, and then the answer', `refund:${SUBSCRIPTION}%3A2026-07:REFUND1`, () => answer(month)],
      ['the key the app had sent, and then the answer', 'staff-1', answer],
    ])('keeps the entry of an earlier version under %s', async (_name, key, step) => {
      await earlier(key, -325n, '2026-08-02T10:00:03Z')
      await step()
      expect(await deltas()).toEqual([-325n])
    })

    it('is there once when the app books the answer under its own key after the message', async () => {
      await message()
      await answer('SALE1', true)
      expect(await deltas()).toEqual([-325n])
    })

    it('is there once when the app books the answer under its own key before the message, which has that key', async () => {
      await answer('SALE1', true)
      await deliver(paypal({ refunds: [refund({ invoice_number: 'staff-1' })] }), refunded())
      expect(await deltas()).toEqual([-325n])
    })

    it('is another one than a second refund of the same amount', async () => {
      await answer()
      const second = { id: 'REFUND2', state: 'completed', sale_id: 'SALE1', amount: { total: '-3.25', currency: 'USD' } }
      await deliver(paypal({ refunds: [second] }), refunded(second, 'WH-REFUND-2'))
      expect(await deltas()).toEqual([-325n, -325n])
    })
  })

})
