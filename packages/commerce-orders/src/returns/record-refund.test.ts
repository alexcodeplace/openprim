import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { claimForCharge } from '../claim-for-charge.js'
import { createOrder } from '../create-order.js'
import { markPaid } from '../mark-paid.js'
import { pushSchema } from '../migrate.js'
import { order, ordersSchema, refundIntent } from '../schema.js'
import { executeRefund } from './execute-refund.js'
import { reconcileStuckRefunds } from './reconcile-stuck-refunds.js'
import { recordRefund } from './record-refund.js'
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

  it('ends the order when more than its total went back', async () => {
    const { record, status } = await setup()
    await record({ providerRef: 're_1', amount: 1200n })
    expect(await status()).toBe('refunded')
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
