import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { createOrder, claimForCharge, markPaid, pushSchema as pushOrders } from '@openprim/commerce-orders'
import { pushSchema as pushFulfillment } from '@openprim/commerce-fulfillment'
import { system } from '@openprim/util/actor'
import { createManualShipment, getManualShipment, pushManualSchema, isManualShipmentError, type ManualShipmentCommand } from './manual.js'
import { applyAsVendor, approveVendor, suspendVendor } from './vendor.js'
import { pushSchema as pushMarketplace } from './migrate.js'
import { marketplaceFulfillmentDbSchema, getVendorManualShipment, advanceVendorManualShipment, type VendorShipmentCommand } from './fulfillment.js'

let db: ReturnType<typeof createPgliteClient<typeof marketplaceFulfillmentDbSchema>>
const ownerA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ownerB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const admin = system
let vendorA: string, vendorB: string
beforeEach(async () => {
  db = createPgliteClient({ schema: marketplaceFulfillmentDbSchema })
  await pushMarketplace(db); await pushOrders(db); await pushFulfillment(db); await pushManualSchema(db)
  const vendors = await db.transaction(async tx => {
    const a = await applyAsVendor(tx, { ownerUserId: ownerA, name: 'Seller A' })
    const b = await applyAsVendor(tx, { ownerUserId: ownerB, name: 'Seller B' })
    await approveVendor(tx, admin, a.id); await approveVendor(tx, admin, b.id)
    return [a.id, b.id] as const
  })
  vendorA = vendors[0]; vendorB = vendors[1]
})
afterEach(async () => { await db?.$client.close() })
async function parcel(seller: string, buyer = ownerA) {
  const value = await db.transaction(async tx => {
    const order = await createOrder(tx, {
      idempotencyKey: crypto.randomUUID(), buyerRef: { userId: buyer }, currency: 'USD', priceMode: 'exclusive',
      subtotal: 100n, total: 100n, tax: 0n, discount: 0n,
      lines: [{ variantId: crypto.randomUUID(), kind: 'physical', qty: 1, unitPrice: 100n, lineTotal: 100n, currency: 'USD', vendorId: seller }],
      splits: [{ vendorId: seller, amount: 100n, funder: 'vendor' }],
    })
    await claimForCharge(tx, order.id); await markPaid(tx, order.id, `charge_${order.id}`)
    return createManualShipment(tx, admin, { orderId: order.id, operationId: 'create', method: 'delivery',
      lineIds: order.lines.map(line => line.id), address: { line1: 'Private delivery address', city: 'City', postalCode: '', country: 'US' } })
  })
  return value.shipment.id
}
const notFound = (error: unknown) => isManualShipmentError(error) && error.code === 'SHIPMENT_NOT_FOUND'

describe('seller-derived manual fulfillment', () => {
  it('ignores forged seller/admin grants on both read and write paths', async () => {
    const a = await parcel(vendorA, ownerB), b = await parcel(vendorB, ownerB)
    const forged = { userId: ownerA, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'], vendorId: vendorB }
    expect((await getVendorManualShipment(db, forged, a)).vendorId).toBe(vendorA)
    await expect(getVendorManualShipment(db, forged, b)).rejects.toSatisfy(notFound)
    const command = { kind: 'dispatch' } as const
    await expect(db.transaction(tx => advanceVendorManualShipment(tx, forged, { shipmentId: b, operationId: 'send', command }))).rejects.toSatisfy(notFound)
    expect((await getManualShipment(db, admin, b)).shipment.status).toBe('pending')
    expect((await db.transaction(tx => advanceVendorManualShipment(tx, forged, { shipmentId: a, operationId: 'send', command }))).shipment.status).toBe('in_transit')
  })

  it('does not let a seller enter another seller shipment through their separate buyer role', async () => {
    const id = await parcel(vendorB, ownerA)
    expect((await getManualShipment(db, { userId: ownerA, capabilities: [] }, id)).shipment.id).toBe(id)
    for (const requested of [id, crypto.randomUUID(), 'invalid']) {
      await expect(getVendorManualShipment(db, { userId: ownerA, capabilities: [] }, requested)).rejects.toSatisfy(notFound)
    }
  })

  it('allows completing existing sold orders after suspension but never seller-authored buyer confirmation', async () => {
    const id = await parcel(vendorA, ownerB)
    await db.transaction(tx => suspendVendor(tx, admin, vendorA))
    const actor = { userId: ownerA, capabilities: [] }
    await db.transaction(tx => advanceVendorManualShipment(tx, actor, { shipmentId: id, operationId: 'send', command: { kind: 'dispatch' } }))
    await db.transaction(tx => advanceVendorManualShipment(tx, actor, { shipmentId: id, operationId: 'delivered', command: { kind: 'delivery-reported' } }))
    const forbidden: ManualShipmentCommand = { kind: 'confirm-receipt' }
    await expect(db.transaction(tx => advanceVendorManualShipment(tx, actor, { shipmentId: id, operationId: 'confirm', command: forbidden as unknown as VendorShipmentCommand }))).rejects.toMatchObject({ code: 'SHIPMENT_FORBIDDEN' })
    expect((await getVendorManualShipment(db, actor, id)).confirmedAt).toBeNull()
  })
})
