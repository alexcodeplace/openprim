import { readFileSync } from 'node:fs'
import { confirmRefund, type RefundRequest, type RefundResult } from '@openprim/billing'
import { createPgliteClient } from '@openprim/db/pglite'
import { appendEntry } from '@openprim/ledger'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pushSchema } from '../migrate.js'
import { refundIntent } from '../schema.js'
import { createLedgerTable, ledger, paidOrder, schema } from './stripe-refunds.test-support.js'

const db = createPgliteClient({ schema })
beforeAll(async () => {
  await pushSchema(db)
  await createLedgerTable(db)
})
afterAll(async () => { await db.$client.close() })

type Order = Awaited<ReturnType<typeof paidOrder>>
const callers: [string, (order: Order) => Promise<void>][] = [
  ['the webhook', ({ callers }) => callers.webhook()],
  ['the webhook, with some of its fields', ({ callers }) => callers.webhook('some')],
  ['executeRefund, and the app books its result', ({ callers }) => callers.shop()],
  ['executeRefund, and the app books some fields of its result', ({ callers }) => callers.shop('some')],
  ['executeRefund through refundCharge', ({ callers }) => callers.shopThroughRefundCharge()],
  ['the timer', ({ callers }) => callers.timer()],
]

describe('a new refund', () => {
  it.each([callers, [...callers].reverse()].map((order) => [order[0]![0], order] as const))('is booked once by everybody, starting with %s', async (_first, everybody) => {
    const order = await paidOrder(db)
    await order.refund(order.provider.refund) // Stripe has to make it before its webhook can come
    for (const [, book] of everybody) await book(order)
    expect(await order.refundEntries()).toEqual([order.oldKeys.webhook()])
    expect(await order.balance()).toBe(4000n)
    expect(order.refunds).toHaveLength(1)
  })

  it('of a payment that was made elsewhere is booked as before', async () => {
    const order = await paidOrder(db, { chargeKey: null })
    await order.callers.shop()
    await order.callers.webhook() // it knows no charge key, so it reports no refund
    await order.callers.shopThroughRefundCharge()
    expect(await order.refundEntries()).toEqual([order.oldKeys.shop()])
  })
})

/** What an earlier version may have left behind. */
const leftBehind: [string, 'shop' | 'webhook', (order: Order) => Promise<unknown>][] = [
  ['a refund that is done', 'shop', ({ earlierVersion }) => earlierVersion.refunds()],
  ['a refund that is done', 'webhook', ({ earlierVersion }) => earlierVersion.refunds()],
  ['a refund that is open', 'shop', ({ earlierVersion }) => earlierVersion.losesTheAnswer()],
  ['a refund that is open', 'webhook', ({ earlierVersion }) => earlierVersion.losesTheAnswer()],
]
describe.each(leftBehind)('%s, booked by the %s of an earlier version', (_state, by, leave) => {
  it.each(callers)('is not booked again by %s', async (_name, book) => {
    const order = await paidOrder(db)
    await leave(order)
    await order.earlierVersion.books(by)

    await book(order)
    expect(await order.refundEntries()).toEqual([order.oldKeys[by]()])
    expect(await order.balance()).toBe(4000n)
  })

  it.each([callers, [...callers].reverse()].map((order) => [order[0]![0], order] as const))('is not booked again by everybody, starting with %s', async (_first, everybody) => {
    const order = await paidOrder(db)
    await leave(order)
    await order.earlierVersion.books(by)

    for (const [, book] of everybody) await book(order)
    expect(await order.refundEntries()).toEqual([order.oldKeys[by]()])
    expect(order.refunds).toHaveLength(1)
    const [intent] = await db.select().from(refundIntent).where(eq(refundIntent.orderId, order.order.id))
    expect(intent!.status).toBe('executed')
  })
})

describe('a refund that an earlier version left open and nobody booked', () => {
  it.each(callers)('is booked once, starting with %s', async (_name, book) => {
    const order = await paidOrder(db)
    await order.earlierVersion.losesTheAnswer()

    await book(order)
    for (const [, again] of callers) await again(order)
    expect(await order.refundEntries()).toHaveLength(1)
    expect(await order.balance()).toBe(4000n)
    expect(order.refunds).toHaveLength(1)
  })
})

describe('a refund that an earlier version finished and nobody booked', () => {
  it.each(callers.filter(([name]) => name !== 'the timer' && !name.includes('refundCharge')))('is booked once, starting with %s', async (_name, book) => {
    const order = await paidOrder(db)
    await order.earlierVersion.refunds()

    await book(order)
    for (const [, again] of callers) await again(order)
    expect(await order.refundEntries()).toHaveLength(1)
    expect(await order.balance()).toBe(4000n)
  })
})

it('books a PayPal refund once, however often the shop does it', async () => {
  const order = await paidOrder(db)
  const paypal = async ({ refundKey, chargeKey, amount }: RefundRequest): Promise<RefundResult> =>
    ({ kind: 'refunded', refundKey, chargeKey, providerRef: '0P209507D6694645N', amount, currency: 'EUR' })
  for (let i = 0; i < 2; i++) {
    const result = await order.refund(paypal)
    if (result.kind !== 'refunded') throw new Error(result.kind)
    await confirmRefund(result.refundKey, result, { ledger, db })
  }
  const { rows } = await db.execute(sql`SELECT count(*)::int AS entries FROM ledger_entries e JOIN refund_intent r ON r.refund_key = e.idempotency_key WHERE r.order_id = ${order.order.id}`) as unknown as { rows: { entries: number }[] }
  expect(rows).toEqual([{ entries: 1 }])
})

describe('the query of the README', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8')
  const query = /```sql\n(WITH booked[\s\S]*?)```/.exec(readme)![1]!
  type Row = { refund: string; currency: string; too_much: string | number | bigint }
  const find = async () => (await db.execute(sql.raw(query)) as unknown as { rows: Row[] }).rows

  it('finds refunds that were booked twice, and the correction ends it', async () => {
    const [twice, purchase, once, open] = [await paidOrder(db), await paidOrder(db), await paidOrder(db), await paidOrder(db)]
    await twice.earlierVersion.refunds()
    await twice.earlierVersion.books('shop')
    await twice.earlierVersion.books('webhook')
    // A purchase books its refunds under the key of the request.
    await purchase.earlierVersion.refunds()
    await purchase.earlierVersion.books('webhook')
    const [intent] = await db.select().from(refundIntent).where(eq(refundIntent.orderId, purchase.order.id))
    await appendEntry(db, { key: intent!.refundKey, delta: -6000n, currency: 'EUR', reason: 'refund' })
    await once.callers.shop()
    await once.callers.webhook()
    await open.earlierVersion.losesTheAnswer()
    expect(await twice.balance()).toBe(-2000n)

    const found = await find()
    expect(found.map((row) => ({ ...row, too_much: Number(row.too_much) })).sort((a, b) => a.refund.localeCompare(b.refund))).toEqual(
      [twice, purchase].map((order) => ({ refund: order.refundId(), currency: 'EUR', too_much: 6000 })).sort((a, b) => a.refund.localeCompare(b.refund)))

    for (const row of found) {
      await appendEntry(db, { key: `correction:${row.refund}`, delta: BigInt(row.too_much), currency: row.currency, reason: `Refund ${row.refund} was booked twice` })
    }
    expect(await twice.balance()).toBe(4000n)
    expect(await find()).toEqual([])

    // Whoever comes later still adds nothing.
    for (const [, book] of callers) await book(twice)
    expect(await twice.balance()).toBe(4000n)
  })
})
