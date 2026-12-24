import { readFileSync } from 'node:fs'
import { confirmRefund, type RefundRequest, type RefundResult } from '@openprim/billing'
import { createPgliteClient } from '@openprim/db/pglite'
import { dbLedger } from '@openprim/ledger'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pushSchema } from '../migrate.js'
import { refundIntent } from '../schema.js'
import { createLedgerTable, paidOrder, schema } from './stripe-refunds.test-support.js'
import type { RefundPort } from './types.js'

const db = createPgliteClient({ schema })
const ledger = dbLedger(db)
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

  it('has the same result when executeRefund is repeated', async () => {
    const order = await paidOrder(db)
    const first = await order.refund(order.provider.refund)
    expect(first).toMatchObject({ refundKey: order.oldKeys.webhook(), providerChargeId: order.payment.id })
    expect(await order.refund(order.provider.refund)).toEqual(first)
  })

  it('is booked once when the app names it after its request and the webhook comes first', async () => {
    const order = await paidOrder(db)
    const own: RefundPort = async (request) => {
      const result = await order.provider.refund(request)
      if (result.kind !== 'refunded') return result
      const { chargeKey, providerRef, amount, currency } = result
      return { kind: 'refunded', refundKey: request.refundKey, chargeKey, providerRef, amount, currency }
    }
    await order.refund(own)
    await order.callers.webhook()
    const again = await order.refund(own)
    if (again.kind !== 'refunded') throw new Error(again.kind)
    await confirmRefund(again.refundKey, again, { ledger })
    expect(await order.refundEntries()).toEqual([order.oldKeys.webhook()])
    expect(await order.balance()).toBe(4000n)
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
    await confirmRefund(result.refundKey, result, { ledger })
  }
  const { rows } = await db.execute(sql`SELECT count(*)::int AS entries FROM ledger_entries e JOIN refund_intent r ON r.refund_key = e.idempotency_key WHERE r.order_id = ${order.order.id}`) as unknown as { rows: { entries: number }[] }
  expect(rows).toEqual([{ entries: 1 }])
})

describe('the query of the README', () => {
  const add = (key: string, delta: bigint) => ledger.append({ key, delta, currency: 'EUR', reason: 'refund' })
  /** As the README says. */
  const correct = (row: Row) => ledger.append({
    key: `correction:${row.refund}:${row.amount}`, delta: BigInt(row.too_much), currency: row.currency, reason: `Refund ${row.refund} was booked twice`,
  })

  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8')
  const query = /```sql\n(WITH booked[\s\S]*?)```/.exec(readme)![1]!
  type Row = { refund: string; currency: string; amount: string | number | bigint; too_much: string | number | bigint; keys: string[] }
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
    await ledger.append({ key: intent!.refundKey, delta: -6000n, currency: 'EUR', reason: 'refund' })
    await once.callers.shop()
    await once.callers.webhook()
    await open.earlierVersion.losesTheAnswer()
    expect(await twice.balance()).toBe(-2000n)

    const found = await find()
    const byRefund = (a: { refund: string }, b: { refund: string }) => a.refund.localeCompare(b.refund)
    expect(found.map((row) => ({ ...row, amount: Number(row.amount), too_much: Number(row.too_much), keys: [...row.keys].sort() })).sort(byRefund)).toEqual([
      { refund: twice.refundId(), currency: 'EUR', amount: 6000, too_much: 6000, keys: [twice.oldKeys.shop(), twice.oldKeys.webhook()].sort() },
      { refund: purchase.refundId(), currency: 'EUR', amount: 6000, too_much: 6000, keys: [intent!.refundKey, purchase.oldKeys.webhook()].sort() },
    ].sort(byRefund))

    for (const row of found) await correct(row)
    expect(await twice.balance()).toBe(4000n)
    expect(await find()).toEqual([])

    // Whoever comes later still adds nothing.
    for (const [, book] of callers) await book(twice)
    expect(await twice.balance()).toBe(4000n)
  })

  it('finds nothing in a ledger that is right', async () => {
    const [seller, failed, parts] = [await paidOrder(db), await paidOrder(db), await paidOrder(db)]
    await seller.callers.shop()
    await add(`refund:seller-a:${seller.refundId()}`, -5400n)
    await failed.callers.shop()
    await add(`refund:failed:${failed.refundId()}`, 6000n)
    await parts.callers.shop()
    await add(`refund:${encodeURIComponent(parts.chargeKey)}:re_3Nispe2eZvKYlo2C99999999`, -6000n) // another refund with the same amount
    expect(await find()).toEqual([])
  })

  it('finds only the refund when it was booked twice beside a share', async () => {
    const order = await paidOrder(db)
    await order.earlierVersion.refunds()
    for (const by of ['shop', 'webhook'] as const) await order.earlierVersion.books(by)
    await add(`refund:seller-a:${order.refundId()}`, -5400n)
    const [row, ...others] = await find()
    expect(others).toEqual([])
    expect(Number(row!.too_much)).toBe(6000)
    expect([...row!.keys].sort()).toEqual([order.oldKeys.shop(), order.oldKeys.webhook()].sort())
    await correct(row!)
    expect(await find()).toEqual([])
  })

  it('keeps two rows of one refund apart, so that both can be corrected', async () => {
    const order = await paidOrder(db)
    await order.earlierVersion.refunds()
    for (const by of ['shop', 'webhook'] as const) await order.earlierVersion.books(by)
    for (const share of ['seller-a', 'seller-a-again']) await add(`refund:${share}:${order.refundId()}`, -5400n)
    const rows = await find()
    expect(rows.map(({ amount, too_much }) => [Number(amount), Number(too_much)]).sort()).toEqual([[5400, 5400], [6000, 6000]])

    await correct(rows.find(({ amount }) => Number(amount) === 6000)!)
    const left = await find()
    expect(left.map(({ amount }) => Number(amount))).toEqual([5400])
    expect((await correct(left[0]!)).inserted).toBe(true)
    expect(await find()).toEqual([])
    expect(await order.balance()).toBe(10000n - 6000n - 5400n)
  })

  it('also shows a share as high as the refund, and its key tells what it is', async () => {
    const order = await paidOrder(db)
    await order.callers.shop()
    await add(`refund:seller-a:${order.refundId()}`, -6000n)
    const [row, ...others] = await find()
    expect(others).toEqual([])
    expect([...row!.keys].sort()).toEqual([order.oldKeys.webhook(), `refund:seller-a:${order.refundId()}`].sort())
  })
})
