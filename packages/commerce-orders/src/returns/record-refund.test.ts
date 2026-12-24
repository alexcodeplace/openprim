import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { claimForCharge } from '../claim-for-charge.js'
import { createOrder } from '../create-order.js'
import { getOrderById } from '../get-order-by-id.js'
import { markPaid } from '../mark-paid.js'
import { pushSchema } from '../migrate.js'
import { order, ordersSchema, refundIntent } from '../schema.js'
import { executeRefund } from './execute-refund.js'
import { reconcileStuckRefunds } from './reconcile-stuck-refunds.js'
import { recordRefund, recordRefundFailed } from './record-refund.js'
import { lineRefundStates } from './refunded-lines.js'

async function setup({ paid = true } = {}) {
  const db = createPgliteClient({ schema: ordersSchema })
  await pushSchema(db)
  const { id: orderId, lines } = await db.transaction((tx) => createOrder(tx, {
    idempotencyKey: crypto.randomUUID(), buyerRef: { userId: '33333333-3333-4333-8333-333333333333' }, currency: 'EUR', priceMode: 'exclusive',
    subtotal: 1000n, tax: 0n, discount: 0n, total: 1000n, splits: [{ vendorId: null, amount: 1000n, funder: 'platform' }],
    lines: [{ variantId: crypto.randomUUID(), kind: 'digital', qty: 1, unitPrice: 1000n, lineTotal: 1000n, currency: 'EUR', vendorId: null }],
  }))
  await db.transaction((tx) => claimForCharge(tx, orderId))
  if (paid) await db.transaction((tx) => markPaid(tx, orderId, 'pi_1'))
  return {
    db, orderId, line: lines[0]!.id,
    record: (refund: { providerRef: string; amount: bigint; intentId?: string }) => db.transaction((tx) => recordRefund(tx, { orderId, ...refund })),
    fail: (refund: { providerRef: string; amount: bigint; intentId?: string }) => db.transaction((tx) => recordRefundFailed(tx, { orderId, ...refund })),
    refunds: () => db.select().from(refundIntent).where(eq(refundIntent.orderId, orderId)).orderBy(refundIntent.seq),
    status: async () => (await db.select().from(order).where(eq(order.id, orderId)))[0]?.status,
  }
}

describe('recordRefund', () => {
  it('saves a refund that was made elsewhere once, and nothing sends it later', async () => {
    const { db, record, refunds, status, orderId, line } = await setup()
    expect([await record({ providerRef: 're_1', amount: 300n }), await record({ providerRef: 're_1', amount: 300n })]).toEqual([true, false])
    expect(await refunds()).toMatchObject([{ seq: 1, amount: 300n, status: 'executed', providerRef: 're_1', lines: null, operationId: 'made-elsewhere:re_1' }])
    expect([await status(), (await lineRefundStates(db, orderId)).get(line)]).toEqual(['partially_refunded', 'partial'])
    const sent: string[] = []
    await reconcileStuckRefunds(db, async (request) => { sent.push(request.refundKey); return { kind: 'pending' } })
    expect(sent).toEqual([])
    await record({ providerRef: 're_2', amount: 700n })
    expect([await status(), (await refunds()).map((refund) => refund.seq)]).toEqual(['refunded', [1, 2]])
  })

  it('counts for the limit of the next refund', async () => {
    const { db, record, orderId, line } = await setup()
    await record({ providerRef: 're_1', amount: 300n })
    const refund = (amount: bigint) => executeRefund(db, orderId, [{ orderLineId: line, qty: 1, amount }], async () => ({ kind: 'pending' }), { isAdmin: true })
    await expect(refund(701n)).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_PAID' })
    await expect(refund(700n)).resolves.toEqual({ kind: 'pending' })
  })

  it('ends a refund that was asked for', async () => {
    const { db, record, refunds, status, orderId, line } = await setup()
    await executeRefund(db, orderId, [{ orderLineId: line, qty: 1, amount: 1000n }], async () => ({ kind: 'pending' }), { isAdmin: true }, { operationId: 'one' })
    const intentId = (await refunds())[0]!.id
    expect([await record({ providerRef: 're_1', amount: 1000n, intentId }), await record({ providerRef: 're_1', amount: 1000n, intentId })]).toEqual([true, false])
    expect(await refunds()).toMatchObject([{ id: intentId, status: 'executed', providerRef: 're_1', operationId: 'one' }])
    expect(await status()).toBe('refunded')
  })

  it('ends a refund that was given up, when the provider has it after all', async () => {
    const { db, record, refunds, status, orderId, line } = await setup()
    await executeRefund(db, orderId, [{ orderLineId: line, qty: 1, amount: 1000n }], async () => ({ kind: 'pending' }), { isAdmin: true })
    const intentId = (await refunds())[0]!.id
    await db.update(refundIntent).set({ status: 'failed' })
    expect(await record({ providerRef: 're_1', amount: 1000n, intentId })).toBe(true)
    expect(await refunds()).toMatchObject([{ id: intentId, status: 'executed', providerRef: 're_1' }])
    expect(await status()).toBe('refunded')
  })

  it('saves both when the provider sent the money of one refund twice', async () => {
    const { db, record, refunds, status, orderId, line } = await setup()
    await executeRefund(db, orderId, [{ orderLineId: line, qty: 1, amount: 500n }], async () => ({ kind: 'pending' }), { isAdmin: true })
    const intentId = (await refunds())[0]!.id
    const answers = []
    for (const providerRef of ['re_1', 're_2', 're_2']) answers.push(await record({ providerRef, amount: 500n, intentId }))
    expect(answers).toEqual([true, true, false])
    expect(await refunds()).toMatchObject([{ id: intentId, status: 'executed', providerRef: 're_1' }, { status: 'executed', providerRef: 're_2', lines: null }])
    expect(await status()).toBe('refunded')
  })

  it('counts a refund once when the provider tells about it before it answers', async () => {
    const { db, record, refunds, status, orderId, line } = await setup()
    const lines = [{ orderLineId: line, qty: 1, amount: 300n }]
    await executeRefund(db, orderId, lines, async ({ refundKey, chargeKey }) => {
      await record({ providerRef: 're_1', amount: 300n })
      return { kind: 'refunded', refundKey, chargeKey, providerRef: 're_1', amount: 300, currency: 'EUR' }
    }, { isAdmin: true }, { operationId: 'one' })
    expect(await refunds()).toMatchObject([{ amount: 300n, status: 'executed', providerRef: 're_1', operationId: 'one', lines: { [line]: { qty: 1 } } }])
    expect(await status()).toBe('partially_refunded')
    expect(await record({ providerRef: 're_1', amount: 300n })).toBe(false)
  })

  it('says that an order is refunded when more than its total went back', async () => {
    const { db, record, refunds, status, orderId, line } = await setup()
    await executeRefund(db, orderId, [{ orderLineId: line, qty: 1, amount: 700n }], async () => ({ kind: 'pending' }), { isAdmin: true })
    await record({ providerRef: 're_1', amount: 1000n })
    expect(await record({ providerRef: 're_2', amount: 700n, intentId: (await refunds())[0]!.id })).toBe(true)
    expect(await status()).toBe('refunded')
  })

  it('refuses a refund of another order or amount, and saves nothing', async () => {
    const { db, record, refunds, status, orderId, line } = await setup()
    await executeRefund(db, orderId, [{ orderLineId: line, qty: 1, amount: 300n }], async () => ({ kind: 'pending' }), { isAdmin: true })
    const before = await refunds()
    const intentId = before[0]!.id
    for (const [refund, field] of [
      [{ providerRef: 're_1', amount: 300n, intentId: crypto.randomUUID() }, 'intentId'],
      [{ providerRef: 're_1', amount: 200n, intentId }, 'amount'],
      [{ providerRef: 're_1', amount: 0n }, 'amount'],
      [{ providerRef: ' ', amount: 300n }, 'providerRef'],
    ] as const) await expect(record(refund)).rejects.toMatchObject({ code: 'ORDER_VALIDATION', field })
    expect([await refunds(), await status()]).toEqual([before, 'paid'])
  })

  it('leaves an order that belongs to a purchase alone', async () => {
    const { db, orderId, line, record, refunds, status } = await setup()
    await executeRefund(db, orderId, [{ orderLineId: line, qty: 1, amount: 300n }], async () => ({ kind: 'pending' }), { isAdmin: true })
    const before = await refunds()
    await db.update(order).set({ financeManaged: true }).where(eq(order.id, orderId))
    for (const refund of [{}, { intentId: before[0]!.id }]) {
      await expect(record({ providerRef: 're_1', amount: 300n, ...refund })).rejects.toMatchObject({ code: 'ORDER_VALIDATION', field: 'finance' })
    }
    expect([await refunds(), await status()]).toEqual([before, 'paid'])
  })

  it('refuses an order that was never paid, or that does not exist', async () => {
    const { db, record } = await setup({ paid: false })
    await expect(record({ providerRef: 're_1', amount: 1n })).rejects.toMatchObject({ code: 'ORDER_NOT_CHARGEABLE' })
    await expect(db.transaction((tx) => recordRefund(tx, { orderId: crypto.randomUUID(), providerRef: 're_1', amount: 1n }))).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' })
  })
})

describe('recordRefundFailed', () => {
  const whole = (line: string) => [{ orderLineId: line, qty: 1, amount: 1000n }]
  /** The provider answers at once. */
  const sent = async ({ refundKey, chargeKey, amount }: { refundKey: string; chargeKey: string; amount: number }) =>
    ({ kind: 'refunded' as const, refundKey, chargeKey, providerRef: 're_1', amount, currency: 'EUR' })

  it.each(['paid', 'fulfilled', 'unfulfillable'] as const)('puts an order back that was %s, once', async (before) => {
    const { db, fail, status, orderId, line } = await setup()
    await db.update(order).set({ status: before })
    await executeRefund(db, orderId, whole(line), sent, { isAdmin: true })
    expect([await status(), (await lineRefundStates(db, orderId)).get(line)]).toEqual(['refunded', 'full'])
    expect((await getOrderById(db, orderId, { isAdmin: true }))?.fulfillmentState.steps).toEqual({})
    expect([await fail({ providerRef: 're_1', amount: 1000n }), await fail({ providerRef: 're_1', amount: 1000n })]).toEqual([true, false])
    expect([await status(), (await lineRefundStates(db, orderId)).get(line)]).toEqual([before, 'none'])
  })

  it('keeps the refunds that did go through', async () => {
    const { record, fail, status } = await setup()
    await record({ providerRef: 're_1', amount: 300n })
    await record({ providerRef: 're_2', amount: 700n })
    expect(await fail({ providerRef: 're_2', amount: 700n })).toBe(true)
    expect(await status()).toBe('partially_refunded')
  })

  it('does not count a success that is told after the failure', async () => {
    const { record, fail, status } = await setup()
    expect(await fail({ providerRef: 're_1', amount: 1000n })).toBe(false)
    expect(await record({ providerRef: 're_1', amount: 1000n })).toBe(false)
    expect(await status()).toBe('paid')
  })

  it('does not count the answer to a request whose failure came first', async () => {
    const { db, fail, refunds, status, orderId, line } = await setup()
    await executeRefund(db, orderId, whole(line), async (request) => {
      await fail({ providerRef: 're_1', amount: 1000n })
      return sent(request)
    }, { isAdmin: true })
    expect(await refunds()).toMatchObject([{ status: 'failed', providerRef: 're_1' }])
    expect(await status()).toBe('paid')
  })

  it('refunds the same lines again once the buyer was paid in another way', async () => {
    const { db, record, fail, refunds, status, orderId, line } = await setup()
    await executeRefund(db, orderId, whole(line), sent, { isAdmin: true })
    await fail({ providerRef: 're_1', amount: 1000n })
    const [{ id: intentId, refundKey }] = await refunds() as [typeof refundIntent.$inferSelect]
    expect(await record({ providerRef: 'transfer-7', amount: 1000n, intentId })).toBe(true)
    const [again] = await refunds()
    expect(again).toMatchObject({ status: 'executed', providerRef: 'transfer-7' })
    expect(again!.resultKey).not.toBe(refundKey)
    expect([await status(), (await lineRefundStates(db, orderId)).get(line)]).toEqual(['refunded', 'full'])
  })
})
