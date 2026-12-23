import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { createOrder } from './create-order.js'
import { isOrderValidationError } from './errors.js'
import { getOrderById } from './get-order-by-id.js'
import { listOrders } from './list-orders.js'
import { pushSchema } from './migrate.js'
import { ordersSchema } from './schema.js'
import { recordStep } from './record-step.js'
import type { Actor, NewOrder } from './types.js'

const VARIANT_A = '11111111-1111-4111-8111-111111111111'
const BUYER_A = '33333333-3333-4333-8333-333333333333'
const BUYER_B = '44444444-4444-4444-8444-444444444444'
const ADMIN_ACTOR: Actor = { isAdmin: true }
const VENDOR_A = 'vendor-a'
const NON_EXISTENT_ORDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

async function freshDb() {
  const db = createPgliteClient({ schema: ordersSchema })
  await pushSchema(db)
  return db
}

function baseOrder(buyerId: string, vendorId: string | null = null): NewOrder {
  return {
    idempotencyKey: crypto.randomUUID(),
    buyerRef: { userId: buyerId },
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
        vendorId,
      },
    ],
    splits: [{ vendorId, amount: 1100n, funder: vendorId ? 'vendor' : 'platform' }],
  }
}

describe('getOrderById', () => {
  it('returns a buyer-owned order with lines and projected steps', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder(BUYER_A, VENDOR_A)))
    await db.transaction((tx) =>
      recordStep(tx, created.id, 'grant-license', { granted: true }),
    )

    const result = await getOrderById(db, created.id, { userId: BUYER_A })

    expect(result).not.toBeNull()
    expect(result!.id).toBe(created.id)
    expect(result!.lines).toHaveLength(1)
    expect(result!.lines[0]?.vendorId).toBe(VENDOR_A)
    expect(result!.fulfillmentState.steps).toEqual({ 'grant-license': { granted: true } })
  })

  it('returns null for a different buyer (A5 — no existence oracle)', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder(BUYER_A)))

    const result = await getOrderById(db, created.id, { userId: BUYER_B })
    expect(result).toBeNull()
  })

  it('returns null for a non-existent id (indistinguishable from not-owned)', async () => {
    const db = await freshDb()

    const notOwned = await getOrderById(db, NON_EXISTENT_ORDER, { userId: BUYER_A })
    expect(notOwned).toBeNull()
  })

  it('lets admin read any order', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder(BUYER_A)))

    const result = await getOrderById(db, created.id, ADMIN_ACTOR)
    expect(result?.id).toBe(created.id)
  })

  it('lets a vendor read an order that contains its line', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder(BUYER_A, VENDOR_A)))

    const result = await getOrderById(db, created.id, { vendorId: VENDOR_A })
    expect(result?.id).toBe(created.id)
  })

  it('shows a vendor only their part of an order with several vendors', async () => {
    const db = await freshDb()
    const line = (vendorId: string | null, lineTotal: bigint) => ({
      variantId: VARIANT_A, kind: 'physical' as const, qty: 1, unitPrice: lineTotal, lineTotal, currency: 'USD', vendorId,
    })
    const created = await db.transaction((tx) => createOrder(tx, {
      ...baseOrder(BUYER_A), subtotal: 1000n, shipping: 70n, tax: 100n, discount: 50n, total: 1120n,
      lines: [line(VENDOR_A, 300n), line('vendor-b', 500n), line(null, 200n)],
      splits: [
        { vendorId: VENDOR_A, amount: 280n, funder: 'vendor' },
        { vendorId: 'vendor-b', amount: 470n, funder: 'vendor' },
        { vendorId: null, amount: 370n, funder: 'platform' },
      ],
    }))
    const [own, other] = [VENDOR_A, 'vendor-b'].map((vendorId) => created.lines.find((item) => item.vendorId === vendorId)!)
    for (const item of [own!, other!]) await db.transaction((tx) => recordStep(tx, created.id, `fulfill:${item.id}`, { lineId: item.id }))

    const single = await getOrderById(db, created.id, { vendorId: VENDOR_A })
    const { items: [listed] } = await listOrders(db, { vendorId: VENDOR_A, userId: BUYER_B })
    for (const view of [single, listed]) {
      expect(view!.lines.map((item) => item.id)).toEqual([own!.id])
      expect(view!.splits.map((split) => split.amount)).toEqual([280n])
      expect(view!.fulfillmentState.steps).toEqual({ [`fulfill:${own!.id}`]: { lineId: own!.id } })
      expect(view).toMatchObject({ subtotal: 300n, tax: 30n, discount: 15n, shipping: 0n, total: 315n })
    }

    const { items: [bought] } = await listOrders(db, { vendorId: VENDOR_A, userId: BUYER_A })
    expect(bought!.lines).toHaveLength(3)
    expect(bought!.total).toBe(1120n)
  })

  it('shows how the money is shared out to an administrator, and to a buyer only their own share as a vendor', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, {
      ...baseOrder(BUYER_A, VENDOR_A),
      splits: [{ vendorId: VENDOR_A, amount: 900n, funder: 'vendor' }, { vendorId: null, amount: 200n, funder: 'platform' }],
    }))
    const shares = async (actor: Actor) => {
      const single = await getOrderById(db, created.id, actor)
      const { items: [listed] } = await listOrders(db, actor)
      expect(listed).toEqual(single)
      expect(single).toMatchObject({ total: 1100n, lines: [{ vendorId: VENDOR_A }] })
      return single!.splits.map((split) => split.amount).sort()
    }
    expect(await shares({ userId: BUYER_A })).toEqual([])
    expect(await shares({ userId: BUYER_A, vendorId: VENDOR_A })).toEqual([900n])
    expect(await shares({ userId: BUYER_A, vendorId: 'vendor-b' })).toEqual([])
    expect(await shares({ userId: BUYER_A, isAdmin: true })).toEqual([200n, 900n])
  })

  it('returns null when vendor has no line on the order', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder(BUYER_A, 'other-vendor')))

    const result = await getOrderById(db, created.id, { vendorId: VENDOR_A })
    expect(result).toBeNull()
  })

  it('rejects malformed id with OrderValidationError', async () => {
    const db = await freshDb()

    await expect(getOrderById(db, 'not-a-uuid', { userId: BUYER_A })).rejects.toSatisfy((e) =>
      isOrderValidationError(e),
    )
  })
})
