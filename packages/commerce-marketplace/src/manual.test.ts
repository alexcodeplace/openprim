import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { createPgliteClient } from '@openprim/db/pglite'
import { createOrder, claimForCharge, markPaid, pushSchema as pushOrdersSchema, recordStep, order, orderStep, refundIntent, type OrderActor, type BuyerRef, type NewOrder } from '@openprim/commerce-orders'
import { createManualShipment, advanceManualShipment, getManualShipment, issuePickupProof, pushManualSchema, manualFulfillmentDbSchema, manualShipment, manualShipmentEvent, ManualShipmentError, isManualShipmentError, type CreateManualShipmentInput, type ManualShipmentCommand, type ShipmentRequester } from './manual.js'
import { buyShippingLabel, carrierWebhookEvent, createShipment, fulfillmentLineStepId, handleCarrierWebhook, pushSchema, shipment, trackShipment } from '@openprim/commerce-fulfillment'
import { createMemoryCarrierAdapter, createMemoryFulfillmentPorts } from '@openprim/commerce-fulfillment/testing'

const buyerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const vendorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const otherVendor = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const admin: OrderActor = { userId: 'operator', capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
const buyer: OrderActor = { userId: buyerId, capabilities: [] }
const seller: OrderActor = { userId: 'seller-user', capabilities: [], vendorId }
const address = { name: 'Fixture Recipient', line1: '1 Test Street', city: 'Test City', postalCode: '00000', country: 'US' }
let db: ReturnType<typeof createPgliteClient<typeof manualFulfillmentDbSchema>>
beforeEach(async () => {
  db = createPgliteClient({ schema: manualFulfillmentDbSchema })
  await pushOrdersSchema(db); await pushSchema(db); await pushManualSchema(db)
})
afterEach(async () => { await db?.$client.close() })

async function paidOrder(vendors: (string | null)[] = [vendorId], paid = true, owner: BuyerRef = { userId: buyerId }) {
  const input: NewOrder = {
    idempotencyKey: crypto.randomUUID(), buyerRef: owner, currency: 'USD', priceMode: 'exclusive',
    subtotal: BigInt(vendors.length) * 100n, tax: 0n, discount: 0n, total: BigInt(vendors.length) * 100n,
    lines: vendors.map(v => ({ variantId: crypto.randomUUID(), kind: 'physical', qty: 1, unitPrice: 100n, lineTotal: 100n, currency: 'USD', vendorId: v })),
    splits: [{ vendorId: null, amount: BigInt(vendors.length) * 100n, funder: 'platform' }],
  }
  const created = await db.transaction(tx => createOrder(tx, input))
  if (paid) await db.transaction(async tx => { await claimForCharge(tx, created.id); await markPaid(tx, created.id, `charge_${created.id}`) })
  return created
}
async function create(method: 'delivery' | 'pickup' = 'delivery') {
  const order = await paidOrder()
  const input: CreateManualShipmentInput = { orderId: order.id, operationId: 'create', lineIds: order.lines.map(l => l.id), method, address, ...(method === 'pickup' ? { pickupLocationId: 'counter' } : {}) }
  return { order, input, value: await db.transaction(tx => createManualShipment(tx, admin, input)) }
}
const advance = (shipmentId: string, command: ManualShipmentCommand, actor: ShipmentRequester = seller, operationId: string = crypto.randomUUID()) =>
  db.transaction(tx => advanceManualShipment(tx, actor, { shipmentId, operationId, command }))

async function rejected(promise: Promise<unknown>, code: string) {
  try { await promise; throw new Error('Expected operation rejection') }
  catch (error) { expect(isManualShipmentError(error)).toBe(true); expect(error).toMatchObject({ code }) }
}

describe('manual fulfillment over actual paid orders', () => {
  it('groups same-seller lines, preserves immutable creation and records existing fulfillment markers exactly once', async () => {
    const order = await paidOrder([vendorId, vendorId])
    const input: CreateManualShipmentInput = { orderId: order.id, operationId: 'dispatch-plan', lineIds: order.lines.map(l => l.id), method: 'delivery', address }
    const first = await db.transaction(tx => createManualShipment(tx, admin, input))
    const again = await db.transaction(tx => createManualShipment(tx, admin, { ...input, lineIds: [...input.lineIds].reverse() }))
    expect(again.shipment.id).toBe(first.shipment.id)
    expect(first).toMatchObject({ vendorId, method: 'delivery', confirmedAt: null, shipment: { status: 'pending', address, lineIds: [...input.lineIds].sort() } })
    expect(await db.select().from(shipment)).toHaveLength(1)
    expect(await db.select().from(orderStep)).toHaveLength(2)
    await rejected(db.transaction(tx => createManualShipment(tx, admin, { ...input, address: { ...address, line1: 'Changed' } })), 'SHIPMENT_CONFLICT')
    await rejected(db.transaction(tx => createManualShipment(tx, admin, { ...input, operationId: 'second-creation' })), 'SHIPMENT_CONFLICT')
  })

  it('does not ship a line whose refund is under way', async () => {
    const bought = await paidOrder([vendorId, vendorId])
    const [refunded, owed] = bought.lines.map(l => l.id)
    await db.insert(refundIntent).values({ orderId: bought.id, seq: 1, amount: 100n, status: 'pending', refundKey: 'refund:manual', lines: { [refunded!]: { qty: 1, amount: '100' } } })
    const ship = (lineId: string) => db.transaction(tx => createManualShipment(tx, admin, { orderId: bought.id, operationId: lineId, lineIds: [lineId], method: 'delivery', address }))
    await rejected(ship(refunded!), 'SHIPMENT_NOT_PAID')
    expect((await ship(owed!)).shipment.lineIds).toEqual([owed])
  })

  it('refuses unpaid orders, non-admin creation, wrong or mixed seller lines and partial allocation', async () => {
    const unpaid = await paidOrder([vendorId], false)
    const input: CreateManualShipmentInput = { orderId: unpaid.id, operationId: 'create', lineIds: unpaid.lines.map(l => l.id), method: 'delivery', address }
    await rejected(db.transaction(tx => createManualShipment(tx, seller, input)), 'SHIPMENT_FORBIDDEN')
    await rejected(db.transaction(tx => createManualShipment(tx, admin, input)), 'SHIPMENT_NOT_PAID')
    const mixed = await paidOrder([vendorId, otherVendor])
    await rejected(db.transaction(tx => createManualShipment(tx, admin, { ...input, orderId: mixed.id, lineIds: mixed.lines.map(l => l.id) })), 'SHIPMENT_INVALID_INPUT')
    await rejected(db.transaction(tx => createManualShipment(tx, admin, { ...input, orderId: mixed.id, lineIds: [unpaid.lines[0]!.id] })), 'SHIPMENT_INVALID_INPUT')
    await db.transaction(tx => recordStep(tx, mixed.id, `fulfill:${mixed.lines[0]!.id}`, { kind: 'physical' }))
    await rejected(db.transaction(tx => createManualShipment(tx, admin, { ...input, orderId: mixed.id, lineIds: [mixed.lines[0]!.id] })), 'SHIPMENT_CONFLICT')
    expect(await db.select().from(shipment)).toHaveLength(0)
  })

  it('recovers the original creation after a later refund without requiring a new paid state', async () => {
    const { order: original, input, value } = await create()
    await db.update(order).set({ status: 'refunded' }).where(eq(order.id, original.id))
    const result = await db.transaction(tx => createManualShipment(tx, admin, input))
    expect(result.shipment.id).toBe(value.shipment.id)
  })

  it('authorizes only the actual buyer, seller or administrator without returning private proof data', async () => {
    const { value } = await create('pickup')
    for (const actor of [buyer, seller, admin]) expect((await getManualShipment(db, actor, value.shipment.id)).shipment.id).toBe(value.shipment.id)
    for (const id of [value.shipment.id, crypto.randomUUID(), 'bad-id']) {
      await rejected(getManualShipment(db, { userId: 'outsider', capabilities: [], vendorId: otherVendor }, id), 'SHIPMENT_NOT_FOUND')
    }
    const viewed = await getManualShipment(db, buyer, value.shipment.id)
    expect(viewed).not.toHaveProperty('pickupProofHash'); expect(viewed).not.toHaveProperty('originalRequest')
  })

  it('requires dispatch before reported delivery and real buyer confirmation before confirming receipt', async () => {
    const { value } = await create()
    await rejected(advance(value.shipment.id, { kind: 'delivery-reported' }), 'SHIPMENT_INVALID_STATE')
    await rejected(advance(value.shipment.id, { kind: 'dispatch' }, buyer), 'SHIPMENT_FORBIDDEN')
    const sent = await advance(value.shipment.id, { kind: 'dispatch', trackingNumber: 'TRACK123', carrierName: 'Manual Carrier' })
    expect(sent.shipment.status).toBe('in_transit')
    await advance(value.shipment.id, { kind: 'delivery-failed' })
    await advance(value.shipment.id, { kind: 'dispatch' })
    const delivered = await advance(value.shipment.id, { kind: 'delivery-reported' })
    expect(delivered.shipment.status).toBe('delivered'); expect(delivered.confirmedAt).toBeNull()
    await rejected(advance(value.shipment.id, { kind: 'confirm-receipt' }), 'SHIPMENT_FORBIDDEN')
    await rejected(advance(value.shipment.id, { kind: 'confirm-receipt' }, admin), 'SHIPMENT_FORBIDDEN')
    const confirmed = await advance(value.shipment.id, { kind: 'confirm-receipt' }, buyer, 'receipt')
    expect(confirmed.shipment.status).toBe('confirmed'); expect(confirmed.confirmedAt).toBeInstanceOf(Date)
    const again = await advance(value.shipment.id, { kind: 'confirm-receipt' }, buyer, 'receipt')
    expect(again.confirmedAt).toEqual(confirmed.confirmedAt)
    await rejected(advance(value.shipment.id, { kind: 'dispatch' }), 'SHIPMENT_INVALID_STATE')
    await rejected(advance(value.shipment.id, { kind: 'cancel' }), 'SHIPMENT_INVALID_STATE')
  })

  it('rejects a changed command under a prior event key while identical replay returns current state', async () => {
    const { value } = await create()
    await advance(value.shipment.id, { kind: 'dispatch', trackingNumber: 'A' }, seller, 'event')
    await advance(value.shipment.id, { kind: 'delivery-reported' })
    expect((await advance(value.shipment.id, { kind: 'dispatch', trackingNumber: 'A' }, seller, 'event')).shipment.status).toBe('delivered')
    await rejected(advance(value.shipment.id, { kind: 'dispatch', trackingNumber: 'B' }, seller, 'event'), 'SHIPMENT_CONFLICT')
  })

  it('allows pre-handoff cancellation, does not confuse delivery with pickup, and refuses unowned commands', async () => {
    const { value } = await create('pickup')
    await rejected(advance(value.shipment.id, { kind: 'dispatch' }), 'SHIPMENT_INVALID_STATE')
    await rejected(advance(value.shipment.id, { kind: 'pickup-ready' }, { ...seller, vendorId: otherVendor }), 'SHIPMENT_NOT_FOUND')
    await advance(value.shipment.id, { kind: 'pickup-ready' })
    expect((await advance(value.shipment.id, { kind: 'cancel' })).shipment.status).toBe('cancelled')
    await rejected(advance(value.shipment.id, { kind: 'pickup-ready' }), 'SHIPMENT_INVALID_STATE')
  })

  it('lets only the buyer issue a ready shipment proof, supports rotation, and consumes it once', async () => {
    const { value } = await create('pickup')
    const issue = (actor: ShipmentRequester = buyer) => db.transaction(tx => issuePickupProof(tx, actor, { shipmentId: value.shipment.id, ttlSeconds: 300 }))
    await rejected(issue(), 'SHIPMENT_INVALID_STATE')
    await advance(value.shipment.id, { kind: 'pickup-ready' })
    await rejected(issue(seller), 'SHIPMENT_FORBIDDEN')
    await rejected(issue(admin), 'SHIPMENT_FORBIDDEN')
    const original = await issue(), rotated = await issue()
    expect(rotated.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const stored = (await db.select().from(manualShipment))[0]!
    expect(stored.pickupProofHash).not.toBe(rotated.token)
    await rejected(advance(value.shipment.id, { kind: 'pickup-collected', token: original.token }), 'PICKUP_PROOF_INVALID')
    await rejected(advance(value.shipment.id, { kind: 'pickup-collected', token: rotated.token }, buyer), 'SHIPMENT_FORBIDDEN')
    const taken = await advance(value.shipment.id, { kind: 'pickup-collected', token: rotated.token }, seller, 'handoff')
    expect(taken.shipment.status).toBe('picked_up'); expect(taken.confirmedAt).toBeInstanceOf(Date)
    const again = await advance(value.shipment.id, { kind: 'pickup-collected', token: rotated.token }, seller, 'handoff')
    expect(again.confirmedAt).toEqual(taken.confirmedAt)
    expect((await db.select().from(manualShipment))[0]).toMatchObject({ pickupProofHash: null, pickupProofExpiresAt: null })
    const events = await db.select().from(manualShipmentEvent)
    expect(JSON.stringify(events)).not.toContain(rotated.token)
    await rejected(advance(value.shipment.id, { kind: 'pickup-collected', token: rotated.token }), 'SHIPMENT_INVALID_STATE')
  })

  it('checks stored expiry at handoff and rejects malformed proof without revealing it', async () => {
    const { value } = await create('pickup')
    await advance(value.shipment.id, { kind: 'pickup-ready' })
    const proof = await db.transaction(tx => issuePickupProof(tx, buyer, { shipmentId: value.shipment.id, ttlSeconds: 60 }))
    await db.update(manualShipment).set({ pickupProofExpiresAt: new Date('2000-01-01T00:00:00Z') }).where(eq(manualShipment.shipmentId, value.shipment.id))
    await rejected(advance(value.shipment.id, { kind: 'pickup-collected', token: proof.token }), 'PICKUP_PROOF_INVALID')
    await rejected(advance(value.shipment.id, { kind: 'pickup-collected', token: 'bad' }), 'PICKUP_PROOF_INVALID')
    expect((await getManualShipment(db, buyer, value.shipment.id)).shipment.status).toBe('pickup_ready')
  })

  it('supports authenticated guest receipt confirmation without a guessed user account', async () => {
    const original = await paidOrder([null], true, { guestEmail: 'buyer@example.test' })
    const value = await db.transaction(tx => createManualShipment(tx, admin, { orderId: original.id, operationId: 'guest', lineIds: original.lines.map(l => l.id), method: 'delivery', address }))
    const guest = { guestEmail: 'buyer@example.test' }
    await rejected(getManualShipment(db, { guestEmail: 'wrong@example.test' }, value.shipment.id), 'SHIPMENT_NOT_FOUND')
    await advance(value.shipment.id, { kind: 'dispatch' }, admin)
    await advance(value.shipment.id, { kind: 'delivery-reported' }, admin)
    expect((await advance(value.shipment.id, { kind: 'confirm-receipt' }, guest)).shipment.status).toBe('confirmed')
  })

  it('rolls back markers and shipment rows when a later event write fails', async () => {
    const original = await paidOrder()
    await db.execute(sql`CREATE FUNCTION refuse_manual_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled write failure'; END $$`)
    await db.execute(sql`CREATE TRIGGER refuse_event BEFORE INSERT ON manual_shipment_event FOR EACH ROW EXECUTE FUNCTION refuse_manual_event()`)
    await expect(db.transaction(tx => createManualShipment(tx, admin, { orderId: original.id, operationId: 'rollback', lineIds: original.lines.map(l => l.id), method: 'delivery', address }))).rejects.toThrow()
    expect(await db.select().from(shipment)).toHaveLength(0)
    expect(await db.select().from(manualShipment)).toHaveLength(0)
    expect(await db.select().from(orderStep)).toHaveLength(0)
  })

  it('uses a real active transaction rather than accepting a cast database or escaped handle', async () => {
    const original = await paidOrder()
    const input: CreateManualShipmentInput = { orderId: original.id, operationId: 'authentic', lineIds: original.lines.map(l => l.id), method: 'delivery', address }
    await expect(createManualShipment(db as unknown as PostgresTransaction<typeof manualFulfillmentDbSchema>, admin, input)).rejects.toSatisfy(isTransactionCapabilityError)
    let escaped: PostgresTransaction<typeof manualFulfillmentDbSchema> | undefined
    await db.transaction(async tx => { escaped = tx })
    await expect(createManualShipment(escaped!, admin, input)).rejects.toSatisfy(isTransactionCapabilityError)
    expect(await db.select().from(shipment)).toHaveLength(0)
    expect(fulfillmentLineStepId(original.lines[0]!.id)).toBe(`fulfill:${original.lines[0]!.id}`)
  })

  it('refuses a new physical handoff after refund while recovering the previously committed event', async () => {
    const { value, order: original } = await create('pickup')
    await advance(value.shipment.id, { kind: 'pickup-ready' }, seller, 'ready')
    const proof = await db.transaction(tx => issuePickupProof(tx, buyer, { shipmentId: value.shipment.id, ttlSeconds: 60 }))
    await db.update(order).set({ status: 'refunded' }).where(eq(order.id, original.id))
    expect((await advance(value.shipment.id, { kind: 'pickup-ready' }, seller, 'ready')).shipment.status).toBe('pickup_ready')
    await rejected(advance(value.shipment.id, { kind: 'pickup-collected', token: proof.token }), 'SHIPMENT_NOT_PAID')
    expect((await db.select().from(manualShipment))[0]!.pickupProofHash).not.toBeNull()
  })

  it('rejects carrier labels/tracking/webhooks on manual shipments and never records carrier confirmation', async () => {
    const { value } = await create()
    let trackCalls = 0
    const carrier = createMemoryCarrierAdapter({ track: async number => { trackCalls++; return { trackingNumber: number, status: 'delivered' } },
      verifyWebhook: async () => ({ eventId: 'manual-injection', shipmentId: value.shipment.id, trackingNumber: 'TRACK', status: 'delivered' }) })
    await expect(buyShippingLabel(db, value.shipment.id, carrier)).rejects.toThrow()
    await expect(trackShipment(db, value.shipment.id, carrier)).rejects.toThrow()
    await expect(handleCarrierWebhook(createMemoryFulfillmentPorts({ db }), carrier, new Request('https://example.test'))).rejects.toThrow()
    expect(carrier.buyLabelCallCount).toBe(0); expect(trackCalls).toBe(0)
    expect((await getManualShipment(db, buyer, value.shipment.id)).shipment.status).toBe('pending')
    expect((await getManualShipment(db, buyer, value.shipment.id)).confirmedAt).toBeNull()
    const invalid = createMemoryCarrierAdapter({ verifyWebhook: async () => ({ eventId: 'bad-confirmed', shipmentId: value.shipment.id, trackingNumber: 'TRACK', status: 'confirmed' }) })
    await expect(handleCarrierWebhook(createMemoryFulfillmentPorts({ db }), invalid, new Request('https://example.test'))).rejects.toThrow()
    expect(await db.select().from(carrierWebhookEvent).where(eq(carrierWebhookEvent.eventId, 'bad-confirmed'))).toHaveLength(0)
  })

  it('keeps delivered final under late carrier tracking and webhook observations', async () => {
    const original = await paidOrder()
    const parcel = await db.transaction(tx => createShipment(tx, { orderId: original.id, lineIds: original.lines.map(l => l.id), address }))
    await db.update(shipment).set({ status: 'delivered', trackingNumber: 'TRACK' }).where(eq(shipment.id, parcel.id))
    const carrier = createMemoryCarrierAdapter({ track: async trackingNumber => ({ trackingNumber, status: 'in_transit' }),
      verifyWebhook: async () => ({ eventId: 'late-observation', shipmentId: parcel.id, trackingNumber: 'TRACK', status: 'failed' }) })
    expect((await trackShipment(db, parcel.id, carrier)).status).toBe('delivered')
    await handleCarrierWebhook(createMemoryFulfillmentPorts({ db }), carrier, new Request('https://example.test'))
    expect((await db.select().from(shipment).where(eq(shipment.id, parcel.id)))[0]?.status).toBe('delivered')
    await db.update(shipment).set({ status: 'failed' }).where(eq(shipment.id, parcel.id))
    expect((await trackShipment(db, parcel.id, carrier)).status).toBe('in_transit')
  })

  it('rejects malformed create snapshots before writes and does not store unexpected address fields', async () => {
    const original = await paidOrder()
    const base: CreateManualShipmentInput = { orderId: original.id, operationId: 'validation', lineIds: original.lines.map(line => line.id), method: 'delivery', address }
    const bad: CreateManualShipmentInput[] = [
      { ...base, lineIds: [base.lineIds[0]!, base.lineIds[0]!] },
      { ...base, lineIds: [] },
      { ...base, lineIds: ['not-a-uuid'] },
      { ...base, operationId: 'bad operation' },
      { ...base, address: { ...address, lat: 91, lon: 0 } },
      { ...base, address: { ...address, lat: 20 } },
      { ...base, address: { ...address, country: 'us' } },
      { ...base, address: { ...address, line1: 'x'.repeat(501) } },
      { ...base, method: 'pickup' },
      { ...base, pickupLocationId: 'not-delivery' },
    ]
    for (const input of bad) await rejected(db.transaction(tx => createManualShipment(tx, admin, input)), 'SHIPMENT_INVALID_INPUT')
    expect(await db.select().from(shipment)).toHaveLength(0)
    const raw = { ...base, address: { ...address, internalNote: 'not public', postalCode: '' } }
    const created = await db.transaction(tx => createManualShipment(tx, admin, raw))
    expect(created.shipment.address).not.toHaveProperty('internalNote')
    expect((await db.select().from(manualShipment))[0]!.originalRequest.address).not.toHaveProperty('internalNote')
  })

  it('fails closed on missing order-line evidence and exposes only structural typed errors', async () => {
    const { value } = await create()
    await db.update(manualShipment).set({ vendorId: otherVendor }).where(eq(manualShipment.shipmentId, value.shipment.id))
    await rejected(getManualShipment(db, buyer, value.shipment.id), 'SHIPMENT_INTEGRITY')
    const error = new ManualShipmentError('SHIPMENT_NOT_FOUND')
    expect(isManualShipmentError({ name: error.name, code: error.code, message: error.message, httpStatus: 404 })).toBe(true)
    expect(isManualShipmentError({ name: error.name, code: error.code, message: error.message, httpStatus: 200 })).toBe(false)
    expect(isManualShipmentError(new Error('other'))).toBe(false)
    expect(isManualShipmentError(null)).toBe(false)
  })

  it('migrates repeatably without losing shipment identity and preserves legacy carrier handling', async () => {
    const { value } = await create()
    await pushSchema(db); await pushManualSchema(db)
    expect((await getManualShipment(db, buyer, value.shipment.id)).shipment.id).toBe(value.shipment.id)
    const rows = await db.select().from(shipment)
    expect(rows[0]?.handling).toBe('manual')
    await expect(db.execute(sql`UPDATE shipment SET handling='invalid' WHERE id=${value.shipment.id}::uuid`)).rejects.toThrow()
  })
})
