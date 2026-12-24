import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { system } from '@openprim/util/actor'
import { createOrder } from './create-order.js'
import { isOrderValidationError } from './errors.js'
import { getOrderById } from './get-order-by-id.js'
import { listOrders } from './list-orders.js'
import { pushSchema } from './migrate.js'
import { ordersSchema } from './schema.js'
import { recordStep } from './record-step.js'
import type { BuyerRef, OrderActor, NewOrder } from './types.js'

const VARIANT_A = '11111111-1111-4111-8111-111111111111'
const BUYER_A = '33333333-3333-4333-8333-333333333333'
const BUYER_B = '44444444-4444-4444-8444-444444444444'
const ADMIN_ACTOR: OrderActor = system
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
      recordStep(tx, created.id, 'grant-license', { granted: true, licenseKey: 'K-1' }),
    )
    const parcel = { kind: 'physical', lineId: created.lines[0]!.id, status: 'in_transit', carrierName: 'DHL', trackingNumber: 'T-1', sentAt: '2026-12-24T10:00:00.000Z' }
    await db.transaction((tx) => recordStep(tx, created.id, 'send-parcel', { ...parcel, trackingUrl: { internal: true }, labelCost: 420 }))

    const result = await getOrderById(db, { userId: BUYER_A, capabilities: [] }, created.id)

    expect(result).not.toBeNull()
    expect(result!.id).toBe(created.id)
    expect(result!.lines).toHaveLength(1)
    expect(result!.lines[0]?.vendorId).toBe(VENDOR_A)
    expect(result!.buyerRef).toEqual({ userId: BUYER_A })
    expect(result!.fulfillmentState.steps).toEqual({ 'grant-license': {}, 'send-parcel': parcel })
    expect((await listOrders(db, { userId: BUYER_A, capabilities: [] })).items).toEqual([result])
    expect((await getOrderById(db, ADMIN_ACTOR, created.id))!.fulfillmentState.steps).toMatchObject({ 'grant-license': { licenseKey: 'K-1' }, 'send-parcel': { labelCost: 420 } })
  })

  it('returns null for a different buyer (A5 — no existence oracle)', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder(BUYER_A)))

    const result = await getOrderById(db, { userId: BUYER_B, capabilities: [] }, created.id)
    expect(result).toBeNull()
  })

  it('returns null for a non-existent id (indistinguishable from not-owned)', async () => {
    const db = await freshDb()

    const notOwned = await getOrderById(db, { userId: BUYER_A, capabilities: [] }, NON_EXISTENT_ORDER)
    expect(notOwned).toBeNull()
  })

  it('lets admin read any order', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder(BUYER_A)))

    const result = await getOrderById(db, ADMIN_ACTOR, created.id)
    expect(result?.id).toBe(created.id)
  })

  it('lets a vendor read an order that contains its line', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder(BUYER_A, VENDOR_A)))

    const result = await getOrderById(db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A }, created.id)
    expect(result?.id).toBe(created.id)
  })

  it.each<[string, BuyerRef]>([['a user', { userId: BUYER_A }], ['a guest', { guestEmail: 'guest@example.com' }]])('shows a vendor their sale to %s without who bought it', async (_name, buyerRef) => {
    const db = await freshDb()
    const line = (vendorId: string) => ({ ...baseOrder(BUYER_A, vendorId).lines[0]!, unitPrice: 250n, lineTotal: 500n })
    const alone = await db.transaction((tx) => createOrder(tx, { ...baseOrder(BUYER_A, VENDOR_A), buyerRef }))
    const shared = await db.transaction((tx) => createOrder(tx, { ...baseOrder(BUYER_A, VENDOR_A), buyerRef, lines: [line(VENDOR_A), line('vendor-b')] }))
    await db.transaction((tx) => recordStep(tx, alone.id, 'send-receipt', { to: 'guest@example.com', status: 'sent' }))
    const seller = { userId: BUYER_B, capabilities: [], vendorId: VENDOR_A }

    const { items } = await listOrders(db, seller)
    expect(items.map((item) => item.id).sort()).toEqual([alone.id, shared.id].sort())
    for (const { id } of [alone, shared]) {
      const single = await getOrderById(db, seller, id)
      expect(items).toContainEqual(single)
      expect(single).not.toHaveProperty('buyerRef')
      expect(JSON.stringify(single, (_key, value: unknown) => typeof value === 'bigint' ? String(value) : value)).not.toMatch(new RegExp(`${BUYER_A}|guest@`))
    }
    expect((await getOrderById(db, seller, alone.id))!.fulfillmentState.steps).toEqual({ 'send-receipt': { status: 'sent' } })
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

    const single = await getOrderById(db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A }, created.id)
    const { items: [listed] } = await listOrders(db, { userId: BUYER_B, capabilities: [], vendorId: VENDOR_A })
    for (const view of [single, listed]) {
      expect(view!.lines.map((item) => item.id)).toEqual([own!.id])
      expect(view!.splits.map((split) => split.amount)).toEqual([280n])
      expect(view!.fulfillmentState.steps).toEqual({ [`fulfill:${own!.id}`]: { lineId: own!.id } })
      expect(view).toMatchObject({ subtotal: 300n, tax: 30n, discount: 15n, shipping: 0n, total: 315n })
    }

    const { items: [bought] } = await listOrders(db, { userId: BUYER_A, capabilities: [], vendorId: VENDOR_A })
    expect(bought!.lines).toHaveLength(3)
    expect(bought!.total).toBe(1120n)
    expect(bought).toHaveProperty('buyerRef', { userId: BUYER_A })
  })

  it('shows how the money is shared out to an administrator, and to a buyer only their own share as a vendor', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, {
      ...baseOrder(BUYER_A, VENDOR_A),
      splits: [{ vendorId: VENDOR_A, amount: 900n, funder: 'vendor' }, { vendorId: null, amount: 200n, funder: 'platform' }],
    }))
    const shares = async (actor: OrderActor) => {
      const single = await getOrderById(db, actor, created.id)
      const { items: [listed] } = await listOrders(db, actor)
      expect(listed).toEqual(single)
      expect(single).toMatchObject({ total: 1100n, lines: [{ vendorId: VENDOR_A }] })
      return single!.splits.map((split) => split.amount).sort()
    }
    expect(await shares({ userId: BUYER_A, capabilities: [] })).toEqual([])
    expect(await shares({ userId: BUYER_A, capabilities: [], vendorId: VENDOR_A })).toEqual([900n])
    expect(await shares({ userId: BUYER_A, capabilities: [], vendorId: 'vendor-b' })).toEqual([])
    for (const capabilities of [['orders.manage'], new Set(['orders.manage'])]) expect(await shares({ userId: BUYER_A, capabilities })).toEqual([200n, 900n])
  })

  it('returns null when vendor has no line on the order', async () => {
    const db = await freshDb()
    const created = await db.transaction((tx) => createOrder(tx, baseOrder(BUYER_A, 'other-vendor')))

    const result = await getOrderById(db, { userId: 'seller-1', capabilities: [], vendorId: VENDOR_A }, created.id)
    expect(result).toBeNull()
  })

  it('rejects malformed id with OrderValidationError', async () => {
    const db = await freshDb()

    await expect(getOrderById(db, { userId: BUYER_A, capabilities: [] }, 'not-a-uuid')).rejects.toSatisfy((e) =>
      isOrderValidationError(e),
    )
  })
})
