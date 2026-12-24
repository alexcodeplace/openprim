import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { pglite } from '@openprim/db/pglite'
import { claimForCharge } from './claim-for-charge.js'
import { createOrder } from './create-order.js'
import { isOrderNotChargeableError } from './errors.js'
import { markPaid } from './mark-paid.js'
import { markUnfulfillable } from './mark-unfulfillable.js'
import { pushSchema } from './migrate.js'
import { order, ordersSchema } from './schema.js'
import type { NewOrder } from './types.js'

const VARIANT_A = '11111111-1111-4111-8111-111111111111'
const BUYER_ID = '33333333-3333-4333-8333-333333333333'
const CHARGE_REF = 'ch_test_abc123'

async function freshDb() {
  const db = pglite(ordersSchema)
  await pushSchema(db)
  return db
}

function baseOrder(): NewOrder {
  return {
    idempotencyKey: crypto.randomUUID(),
    buyerRef: { userId: BUYER_ID },
    currency: 'USD',
    priceMode: 'exclusive',
    subtotal: 1000n,
    tax: 100n,
    discount: 0n,
    total: 1100n,
    lines: [
      {
        variantId: VARIANT_A,
        kind: 'physical',
        qty: 2,
        unitPrice: 500n,
        lineTotal: 1000n,
        currency: 'USD',
        vendorId: null,
      },
    ],
    splits: [{ vendorId: null, amount: 1100n, funder: 'platform' }],
  }
}

async function paidOrder(db: Awaited<ReturnType<typeof freshDb>>) {
  const created = await db.transaction((tx) => createOrder(tx, baseOrder()))
  await db.transaction((tx) => claimForCharge(tx, created.id))
  await db.transaction((tx) => markPaid(tx, created.id, CHARGE_REF))
  return created.id
}

describe('markUnfulfillable', () => {
  it('transitions paid to unfulfillable', async () => {
    const db = await freshDb()
    const orderId = await paidOrder(db)

    await db.transaction((tx) => markUnfulfillable(tx, orderId, 'out_of_stock'))

    const [row] = await db.select().from(order).where(eq(order.id, orderId))
    expect(row?.status).toBe('unfulfillable')
    expect(row?.failureReason).toBe('out_of_stock')
  })

  it('is idempotent on replay', async () => {
    const db = await freshDb()
    const orderId = await paidOrder(db)

    await db.transaction((tx) => markUnfulfillable(tx, orderId, 'out_of_stock'))
    await expect(
      db.transaction((tx) => markUnfulfillable(tx, orderId, 'out_of_stock')),
    ).resolves.toBeUndefined()
  })

  it('rejects on non-paid status with OrderNotChargeableError', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder()))

    await expect(
      db.transaction((tx) => markUnfulfillable(tx, created.id, 'out_of_stock')),
    ).rejects.toSatisfy((e) => isOrderNotChargeableError(e))
  })
})
