import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { claimForCharge } from './claim-for-charge.js'
import { createOrder } from './create-order.js'
import { isOrderNotChargeableError } from './errors.js'
import { failOrder } from './fail-order.js'
import { pushSchema } from './migrate.js'
import { order, ordersSchema } from './schema.js'
import type { NewOrder } from './types.js'

const VARIANT_A = '11111111-1111-4111-8111-111111111111'
const BUYER_ID = '33333333-3333-4333-8333-333333333333'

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

describe('failOrder', () => {
  it('transitions charging to failed and keeps the row selectable', async () => {
    const db = await freshDb()
    const orderId = await chargingOrder(db)

    expect(await db.transaction((tx) => failOrder(tx, orderId, 'card_declined'))).toBe(true)

    const [row] = await db.select().from(order).where(eq(order.id, orderId))
    expect(row).toBeDefined()
    expect(row?.status).toBe('failed')
    expect(row?.failureReason).toBe('card_declined')
  })

  it('is idempotent on replay', async () => {
    const db = await freshDb()
    const orderId = await chargingOrder(db)

    await db.transaction((tx) => failOrder(tx, orderId, 'card_declined'))
    await expect(
      db.transaction((tx) => failOrder(tx, orderId, 'card_declined')),
    ).resolves.toBe(false)

    const [row] = await db.select().from(order).where(eq(order.id, orderId))
    expect(row?.status).toBe('failed')
  })

  it('ends an order whose payment never started, and nobody can start one after that', async () => {
    const db = await freshDb()
    const { id } = await db.transaction((tx) => createOrder(tx, baseOrder()))

    expect(await db.transaction((tx) => failOrder(tx, id, 'abandoned'))).toBe(true)
    await expect(db.transaction((tx) => claimForCharge(tx, id))).rejects.toSatisfy(isOrderNotChargeableError)
  })

  it.each(['paid', 'fulfilled', 'refunded', 'cancelled'] as const)('leaves an order alone that is %s, and says so', async (status) => {
    const db = await freshDb()
    const id = await chargingOrder(db)
    await db.update(order).set({ status }).where(eq(order.id, id))

    expect(await db.transaction((tx) => failOrder(tx, id, 'abandoned'))).toBe(false)
    expect(await db.select().from(order).where(eq(order.id, id))).toMatchObject([{ status, failureReason: null }])
  })

  it('throws for an order that does not exist', async () => {
    const db = await freshDb()
    await expect(db.transaction((tx) => failOrder(tx, crypto.randomUUID(), 'abandoned'))).rejects.toSatisfy(isOrderNotChargeableError)
  })
})
