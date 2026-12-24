import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { getOrderFinance, requestOrderRefund, claimOrderRefundDispatch } from '@openprim/commerce-orders/finance'
import { advanceManualShipment } from './manual.js'
import { sql } from 'drizzle-orm'
import { system } from '@openprim/util/actor'
import { preparePurchase, claimPurchaseCharge, recordPurchaseOutcome, getPurchase, pushPurchaseSchema,
  recordPurchaseRefundOutcome, readPurchaseSettlementSource, purchaseLine, purchaseSession } from './purchase.js'
import { makePurchaseFixture, resetPurchaseFixture, deps, request, attribution, BUYER, OWNER_A, VENDOR_A,
  VENDOR_B, SKU_A, type PurchaseFixtureDb, type PurchaseFixtureSchema } from './purchase-fixture.test-support.js'

let db: PurchaseFixtureDb
beforeAll(async () => { db = await makePurchaseFixture() })
beforeEach(async () => { await resetPurchaseFixture(db) })
afterAll(async () => { await db?.$client.close() })
const TERMS_A = 'aaaaaaaa-1111-4111-8111-111111111111'
const TERMS_B = 'bbbbbbbb-2222-4222-8222-222222222222'
const actor = { userId: BUYER, capabilities: [] }
function configured() {
  const config = deps(), original = config.vendors.lockVendors.bind(config.vendors)
  config.vendors = { async lockVendors(tx, ids) { return (await original(tx, ids)).map(vendor => ({ ...vendor,
    settlementPolicyRef: vendor.vendorId === VENDOR_A ? TERMS_A : TERMS_B })) } }
  return config
}

describe('purchase original seller settlement sources', () => {
  it('preserves historical absent-policy source hashes through the new nullable metadata migration', async () => {
    const config = deps()
    const view = await db.transaction(tx => preparePurchase(tx, config, actor, request(), attribution))
    const [original] = await db.select().from(purchaseSession).where(eq(purchaseSession.id, view.id))
    await db.execute(sql`ALTER TABLE purchase_line DROP COLUMN settlement_policy_ref`)
    await pushPurchaseSchema(db)
    expect(await getPurchase(db, actor, view.id)).toEqual(view)
    const facts = await db.transaction(tx => readPurchaseSettlementSource(tx, config, view.id))
    expect(facts.state).toBe('ready')
    expect(facts.sellers.every(seller => seller.settlementPolicyRef === null)).toBe(true)
    expect((await db.select().from(purchaseSession).where(eq(purchaseSession.id, view.id)))[0]?.promiseHash).toBe(original?.promiseHash)
  })
  it('freezes original per-seller terms and returns exact finance component amounts rather than current commissions', async () => {
    const config = configured()
    const view = await db.transaction(tx => preparePurchase(tx, config, actor, request(), attribution))
    const original = config.vendors.lockVendors.bind(config.vendors)
    config.vendors = { async lockVendors(tx, ids) { return (await original(tx, ids)).map(vendor => ({ ...vendor,
      settlementPolicyRef: crypto.randomUUID(), merchandiseFeeBasisPoints: 1 })) } }
    const ready = await db.transaction(tx => readPurchaseSettlementSource(tx, config, view.id))
    expect(ready.sellers.map(seller => seller.settlementPolicyRef)).toEqual([TERMS_A, TERMS_B])
    expect(ready.sellers.map(seller => seller.components.reduce((sum, item) => sum + item.amountMinor, 0n))).toEqual([900n, 400n])
    expect(ready.paidAt).toBeNull()
    await db.transaction(tx => claimPurchaseCharge(tx, config, actor, view.id))
    const paid = await db.transaction(tx => recordPurchaseOutcome(tx, config, view.id, { kind: 'paid', evidence: {
      kind: 'provider', provider: 'fixture', providerRef: 'original-proof', amountMinor: view.externalMinor, currency: view.currency, settledAt: new Date(),
    } }))
    const facts = await db.transaction(tx => readPurchaseSettlementSource(tx, config, view.id))
    expect(facts).toMatchObject({ purchaseId: view.id, orderId: view.orderId, buyerUserId: BUYER, state: 'paid', paymentRef: 'original-proof', paidAt: paid.paidAt })
    expect(facts.sellers[0]).toMatchObject({ ownerUserId: OWNER_A, settlementPolicyRef: TERMS_A, confirmedAt: null, confirmationRef: null })
    expect(facts.sellers[0]?.shipmentId).toBe(paid.shipments.find(item => item.vendorId === VENDOR_A)?.shipmentId)
    expect(Object.keys(facts.sellers[0]!).sort()).toEqual(['components', 'confirmationRef', 'confirmedAt', 'ownerUserId', 'settlementPolicyRef', 'shipmentId', 'vendorId'])
  })
  it('uses each sellers actual buyer receipt and original executed refund independently', async () => {
    const config = configured()
    const view = await db.transaction(tx => preparePurchase(tx, config, actor, request(), attribution))
    await db.transaction(tx => claimPurchaseCharge(tx, config, actor, view.id))
    const paid = await db.transaction(tx => recordPurchaseOutcome(tx, config, view.id, { kind: 'paid', evidence: {
      kind: 'provider', provider: 'fixture', providerRef: 'seller-proof', amountMinor: view.externalMinor, currency: view.currency, settledAt: new Date(),
    } }))
    const parcel = paid.shipments.find(item => item.vendorId === VENDOR_A)!
    await db.transaction(tx => advanceManualShipment(tx, { userId: OWNER_A, capabilities: [], vendorId: VENDOR_A }, { shipmentId: parcel.shipmentId, operationId: 'dispatch', command: { kind: 'dispatch' } }))
    await db.transaction(tx => advanceManualShipment(tx, { userId: OWNER_A, capabilities: [], vendorId: VENDOR_A }, { shipmentId: parcel.shipmentId, operationId: 'reported', command: { kind: 'delivery-reported' } }))
    expect((await db.transaction(tx => readPurchaseSettlementSource(tx, config, view.id))).sellers[0]?.confirmedAt).toBeNull()
    await db.transaction(tx => advanceManualShipment(tx, actor, { shipmentId: parcel.shipmentId, operationId: 'received', command: { kind: 'confirm-receipt' } }))
    const confirmed = await db.transaction(tx => readPurchaseSettlementSource(tx, config, view.id))
    expect(confirmed.sellers[0]?.confirmedAt).toBeInstanceOf(Date)
    expect(confirmed.sellers[1]?.confirmedAt).toBeNull()
    const finance = await getOrderFinance(db, system, view.orderId)
    const item = finance!.items.find(item => item.id === SKU_A)!
    const refund = await db.transaction(tx => requestOrderRefund(tx, system, { orderId: view.orderId,
      operationId: 'seller-refund', items: [{ itemId: item.id, amountMinor: item.totalMinor }] }))
    await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    await db.transaction(tx => recordPurchaseRefundOutcome(tx, config, view.id, refund.id,
      { kind: 'refunded', provider: 'fixture', providerRef: 'refund-proof', amountMinor: refund.externalMinor, currency: 'USD' }))
    const reversed = await db.transaction(tx => readPurchaseSettlementSource(tx, config, view.id))
    expect(reversed.sellers[0]?.components.reduce((sum, item) => sum + item.refundedMinor, 0n)).toBe(800n)
    expect(reversed.sellers[1]?.components.reduce((sum, item) => sum + item.refundedMinor, 0n)).toBe(0n)
    expect(reversed.sellers[0]?.confirmationRef).toBe(confirmed.sellers[0]?.confirmationRef)
    expect(reversed.paidAt).toEqual(confirmed.paidAt)
  })
  it('rejects changed original terms metadata and requires a genuine transaction capability', async () => {
    const config = configured()
    const view = await db.transaction(tx => preparePurchase(tx, config, actor, request(), attribution))
    await db.update(purchaseLine).set({ settlementPolicyRef: crypto.randomUUID() }).where(eq(purchaseLine.purchaseId, view.id))
    await expect(db.transaction(tx => readPurchaseSettlementSource(tx, config, view.id))).rejects.toMatchObject({ code: 'PURCHASE_INTEGRITY' })
    await expect(readPurchaseSettlementSource(db as unknown as PostgresTransaction<PurchaseFixtureSchema>, config, view.id)).rejects.toSatisfy(isTransactionCapabilityError)
  })
})
