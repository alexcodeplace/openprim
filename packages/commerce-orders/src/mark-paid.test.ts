import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { claimForCharge } from './claim-for-charge.js'
import { createOrder } from './create-order.js'
import {
  isOrderChargeConflictError,
  isOrderNotChargeableError,
} from './errors.js'
import { markPaid } from './mark-paid.js'
import { pushSchema } from './migrate.js'
import { order, ordersSchema } from './schema.js'
import type { NewOrder } from './types.js'

const VARIANT_A = '11111111-1111-4111-8111-111111111111'
const BUYER_ID = '33333333-3333-4333-8333-333333333333'
const CHARGE_REF = 'ch_test_abc123'
const OTHER_CHARGE_REF = 'ch_test_xyz789'

async function freshDb() {
  const db = createPgliteClient({ schema: ordersSchema })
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

async function chargingOrder(db: Awaited<ReturnType<typeof freshDb>>) {
  const created = await db.transaction((tx) => createOrder(tx, baseOrder()))
  await db.transaction((tx) => claimForCharge(tx, created.id))
  return created.id
}

describe('markPaid', () => {
  it('transitions charging to paid', async () => {
    const db = await freshDb()
    const orderId = await chargingOrder(db)

    await db.transaction((tx) => markPaid(tx, orderId, CHARGE_REF))

    const [row] = await db.select().from(order).where(eq(order.id, orderId))
    expect(row?.status).toBe('paid')
    expect(row?.chargeRef).toBe(CHARGE_REF)
  })

  it('is idempotent when replaying the same chargeRef', async () => {
    const db = await freshDb()
    const orderId = await chargingOrder(db)

    await db.transaction((tx) => markPaid(tx, orderId, CHARGE_REF))
    await expect(
      db.transaction((tx) => markPaid(tx, orderId, CHARGE_REF)),
    ).resolves.toBe(false)
  })

  it('throws OrderChargeConflictError on a different chargeRef replay', async () => {
    const db = await freshDb()
    const orderId = await chargingOrder(db)

    await db.transaction((tx) => markPaid(tx, orderId, CHARGE_REF))

    await expect(
      db.transaction((tx) => markPaid(tx, orderId, OTHER_CHARGE_REF)),
    ).rejects.toSatisfy((e) => isOrderChargeConflictError(e))
  })

  it('takes money for an order whose payment was never started, such as a bank transfer', async () => {
    const db = await freshDb()
    const { id } = await db.transaction((tx) => createOrder(tx, baseOrder()))

    const pay = () => db.transaction((tx) => markPaid(tx, id, CHARGE_REF))
    expect([await pay(), await pay()]).toEqual([true, false])
    expect(await db.select().from(order).where(eq(order.id, id))).toMatchObject([{ status: 'paid', chargeRef: CHARGE_REF, paidAt: expect.any(Date) }])
  })

  it.each(['failed', 'cancelled'] as const)('throws when money comes for an order that is %s', async (status) => {
    const db = await freshDb()
    const orderId = await chargingOrder(db)
    await db.update(order).set({ status }).where(eq(order.id, orderId))
    await expect(db.transaction((tx) => markPaid(tx, orderId, CHARGE_REF))).rejects.toSatisfy(isOrderNotChargeableError)
  })

  it('is idempotent when the same chargeRef replays after a refund (div 8 — provider redelivery window)', async () => {
    const db = await freshDb()
    const orderId = await chargingOrder(db)
    await db.transaction((tx) => markPaid(tx, orderId, CHARGE_REF))
    await db.update(order).set({ status: 'refunded' }).where(eq(order.id, orderId))

    await expect(
      db.transaction((tx) => markPaid(tx, orderId, CHARGE_REF)),
    ).resolves.toBe(false)

    const [row] = await db.select().from(order).where(eq(order.id, orderId))
    expect(row?.status).toBe('refunded')
    expect(row?.chargeRef).toBe(CHARGE_REF)
  })

  it('throws OrderChargeConflictError on a different chargeRef after a refund', async () => {
    const db = await freshDb()
    const orderId = await chargingOrder(db)
    await db.transaction((tx) => markPaid(tx, orderId, CHARGE_REF))
    await db.update(order).set({ status: 'refunded' }).where(eq(order.id, orderId))

    await expect(
      db.transaction((tx) => markPaid(tx, orderId, OTHER_CHARGE_REF)),
    ).rejects.toSatisfy((e) => isOrderChargeConflictError(e))
  })
})
