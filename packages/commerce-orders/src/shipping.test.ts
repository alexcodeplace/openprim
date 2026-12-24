import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { createOrder } from './create-order.js'
import { claimForCharge } from './claim-for-charge.js'
import { assertOrderIntegrity } from './integrity.js'
import { getOrderById } from './get-order-by-id.js'
import { listOrders } from './list-orders.js'
import { pushSchema } from './migrate.js'
import { order, orderLine, ordersSchema } from './schema.js'
import type { NewOrder } from './types.js'

let db: ReturnType<typeof createPgliteClient<typeof ordersSchema>>
const buyer = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const sku = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
function input(shipping = 0n) {
  return { idempotencyKey: 'ship-order', buyerRef: { userId: buyer }, currency: 'USD', priceMode: 'exclusive' as const,
    subtotal: 1000n, shipping, tax: 100n, discount: 0n, total: 1100n + shipping,
    lines: [{ variantId: sku, kind: 'physical' as const, qty: 2, unitPrice: 500n, lineTotal: 1000n, currency: 'USD', vendorId: null }],
    splits: [{ vendorId: null, amount: 1100n + shipping, funder: 'platform' as const }] }
}
beforeAll(async () => { db = createPgliteClient({ schema: ordersSchema }); await pushSchema(db) })
beforeEach(async () => { await db.execute(sql`TRUNCATE "order",order_line,vendor_split,order_step,refund_intent`) })
afterAll(async () => { await db?.$client.close() })

describe('explicit order shipping', () => {
  it('persists a separate shipping amount without adding a fake merchandise variant', async () => {
    const request = input(200n)
    expect(() => assertOrderIntegrity(request)).not.toThrow()
    const created = await db.transaction(tx => createOrder(tx, request))
    expect(created).toHaveProperty('shipping', 200n)
    expect(created.subtotal).toBe(1000n); expect(created.total).toBe(1300n)
    expect(created.lines).toHaveLength(1); expect(created.lines[0]?.variantId).toBe(sku)
    expect(await getOrderById(db, { userId: buyer, capabilities: [] }, created.id)).toHaveProperty('shipping', 200n)
    expect((await listOrders(db, { userId: buyer, capabilities: [] }, {})).items[0]).toHaveProperty('shipping', 200n)
    expect(await db.select().from(orderLine)).toHaveLength(1)
    expect(await db.transaction(tx => createOrder(tx, request))).toEqual(created)
  })

  it('keeps explicit shipping when the order is atomically claimed for charging', async () => {
    const created = await db.transaction(tx => createOrder(tx, input(200n)))
    const claimed = await db.transaction(tx => claimForCharge(tx, created.id))
    expect(claimed).toMatchObject({ id: created.id, status: 'charging', shipping: 200n, subtotal: 1000n, total: 1300n })
    expect(() => assertOrderIntegrity(claimed)).not.toThrow()
    await expect(db.transaction(tx => claimForCharge(tx, created.id))).rejects.toMatchObject({ code: 'ORDER_NOT_CHARGEABLE' })
  })

  it('keeps the copied conflict policy when the caller mutates options while creation awaits', async () => {
    const request = input(200n)
    await db.transaction(tx => createOrder(tx, request))
    const options: { onConflict: 'reject' | 'return-existing' } = { onConflict: 'reject' }
    await expect(db.transaction(tx => {
      const pending = createOrder(tx, request, options)
      options.onConflict = 'return-existing'
      return pending
    })).rejects.toMatchObject({ code: 'ORDER_IDEMPOTENCY_CONFLICT' })
    expect(await db.select().from(order)).toHaveLength(1)
  })

  it('keeps the exact old creation preimage and replay when shipping is absent or zero', async () => {
    const request = input()
    const { shipping: _shipping, ...legacy } = request
    const created = await db.transaction(tx => createOrder(tx, legacy))
    const [before] = await db.select().from(order).where(eq(order.id, created.id))
    expect(JSON.parse(before!.requestHash)).not.toHaveProperty('shipping')
    expect(created).toHaveProperty('shipping', 0n)
    expect(await db.transaction(tx => createOrder(tx, request))).toEqual(created)
    const [after] = await db.select().from(order).where(eq(order.id, created.id))
    expect(after?.requestHash).toBe(before?.requestHash)
  })

  it('rejects changed shipping on an old key even when another field preserves grand total', async () => {
    const request = input(200n)
    await db.transaction(tx => createOrder(tx, request))
    await expect(db.transaction(tx => createOrder(tx, { ...request, shipping: 201n, discount: 1n })))
      .rejects.toMatchObject({ code: 'ORDER_IDEMPOTENCY_CONFLICT' })
    expect(await db.select().from(order)).toHaveLength(1)
  })

  it('copies buyer, line, split and shipping before the first asynchronous write', async () => {
    const request = input(200n)
    const created = await db.transaction(async tx => {
      const pending = createOrder(tx, request)
      request.shipping = 900n; request.buyerRef.userId = crypto.randomUUID()
      request.lines[0]!.qty = 99; request.lines[0]!.unitPrice = 999n
      request.splits[0]!.amount = 999n
      return pending
    })
    expect(created.buyerRef).toEqual({ userId: buyer })
    expect(created).toHaveProperty('shipping', 200n)
    expect(created.lines[0]).toMatchObject({ qty: 2, unitPrice: 500n, lineTotal: 1000n })
    expect(created.splits[0]?.amount).toBe(1300n)
  })

  it.each([-1n, 1.5, '10', 9223372036854775808n])('rejects malformed shipping before effects: %s', shipping => {
    const request = { ...input(), shipping }
    return expect(db.transaction(tx => createOrder(tx, request as unknown as NewOrder)))
      .rejects.toMatchObject({ code: 'ORDER_VALIDATION' })
  })

  it('rejects malformed and sparse economic input before inserting any order or children', async () => {
    const base = input()
    const invalid = [
      { ...base, lines: [] }, { ...base, splits: [] },
      { ...base, lines: new Array(1) }, { ...base, splits: new Array(1) },
      { ...base, subtotal: -1n }, { ...base, tax: '100' },
      { ...base, lines: [{ ...base.lines[0], unitPrice: -500n }] },
      { ...base, lines: [{ ...base.lines[0], kind: 'unknown' }] },
      { ...base, splits: [{ ...base.splits[0], funder: 'unknown' }] },
    ]
    for (const candidate of invalid) {
      await expect(db.transaction(tx => createOrder(tx, candidate as unknown as NewOrder)))
        .rejects.toMatchObject({ code: 'ORDER_VALIDATION' })
    }
    expect(await db.select().from(order)).toHaveLength(0)
    expect(await db.select().from(orderLine)).toHaveLength(0)
  })

  it('upgrades a populated old order schema to zero shipping without changing original IDs or hash', async () => {
    const { shipping: _shipping, ...request } = input()
    const created = await db.transaction(tx => createOrder(tx, request))
    const [original] = await db.select().from(order).where(eq(order.id, created.id))
    await db.execute(sql`ALTER TABLE "order" DROP COLUMN shipping`)
    await pushSchema(db); await pushSchema(db)
    const replay = await db.transaction(tx => createOrder(tx, request))
    expect(replay.id).toBe(created.id); expect(replay).toHaveProperty('shipping', 0n)
    expect((await db.select().from(order).where(eq(order.id, created.id)))[0]?.requestHash).toBe(original?.requestHash)
  })
})
