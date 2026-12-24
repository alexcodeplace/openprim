import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaypalCaptureResult } from '@openprim/billing/paypal'
import { stockReservation } from '@openprim/commerce-inventory'
import { claimOrderRefundDispatch, getOrderFinance, requestOrderRefund } from '@openprim/commerce-orders/finance'
import { ledgerEntries } from '@openprim/ledger'
import { system } from '@openprim/util/actor'
import { recordPaypalPurchase } from './paypal.js'
import { claimPurchaseCharge, preparePurchase, purchaseSession, recordPurchaseOutcome, recordPurchaseRefundOutcome } from './purchase.js'
import { attribution, BUYER, deps, makePurchaseFixture, type PurchaseFixtureDb, request, resetPurchaseFixture } from './purchase-fixture.test-support.js'

describe('a purchase paid with PayPal', () => {
  let db: PurchaseFixtureDb
  beforeAll(async () => { db = await makePurchaseFixture() }, 120_000)
  beforeEach(async () => {
    await resetPurchaseFixture(db)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks() })
  afterAll(async () => { await db?.$client.close() })

  const config = deps()
  config.markets[0]!.provider = 'paypal'
  const actor = { userId: BUYER, capabilities: [] }

  /** A purchase whose buyer is at PayPal, and what `captureOrder` can answer for it. */
  async function open() {
    const { id } = await db.transaction((tx) => preparePurchase(tx, config, actor, request(), attribution))
    const charge = (await db.transaction((tx) => claimPurchaseCharge(tx, config, actor, id)))!.request!
    const { chargeKey, amount, currency } = charge
    return {
      id, charge,
      record: (result: PaypalCaptureResult | null) => recordPaypalPurchase({ db, purchaseDeps: config }, id, result),
      notApproved: { kind: 'requires_client_action', chargeKey, providerRef: 'ORDER1', clientSecret: 'https://www.paypal.com/checkoutnow?token=ORDER1' } as const,
      pending: { kind: 'pending', chargeKey, providerRef: 'ORDER1' } as const,
      settled: { kind: 'settled', chargeKey, providerRef: 'CAPTURE1', amount, currency } as const,
    }
  }

  it('waits for the approval and for PayPal, then is paid, and refunded by the payment', async () => {
    const { id, record, notApproved, pending, settled } = await open()
    expect((await record(notApproved)).state).toBe('unknown')
    expect((await record(pending)).state).toBe('unknown')
    const paid = await record(settled)
    expect(paid).toMatchObject({ state: 'paid', providerRef: 'CAPTURE1' })

    const { items } = (await getOrderFinance(db, system, paid.orderId))!
    const { id: refundId } = await db.transaction((tx) => requestOrderRefund(tx, system, {
      orderId: paid.orderId, operationId: 'one-item', items: [{ itemId: items[0]!.id, amountMinor: items[0]!.totalMinor }],
    }))
    const refund = (await db.transaction((tx) => claimOrderRefundDispatch(tx, refundId)))!
    expect(refund.providerChargeRef).toBe('CAPTURE1')
    await expect(db.transaction((tx) => recordPurchaseRefundOutcome(tx, config, id, refundId, {
      kind: 'refunded', provider: 'paypal', providerRef: 'REFUND1', amountMinor: refund.externalMinor, currency: 'USD',
    }))).resolves.toBeDefined()
  })

  it('is paid once when the return page, the webhook and the timer all record it', async () => {
    const { record, settled } = await open()
    const [first, ...others] = await Promise.all([record(settled), record(settled), record(settled)])
    expect(first!.state).toBe('paid')
    expect(others).toEqual([first, first])
    expect(await record(settled)).toEqual(first)
    expect(await db.select().from(ledgerEntries)).toHaveLength(1)
  })

  it('says how to record it when it is recorded as pending, and is paid after that', async () => {
    const { id, charge, record, settled } = await open()
    await expect(db.transaction((tx) => recordPurchaseOutcome(tx, config, id, {
      kind: 'pending', provider: 'paypal', providerRef: 'ORDER1', amountMinor: BigInt(charge.amount), currency: charge.currency,
    }))).rejects.toMatchObject({
      code: 'PURCHASE_INVALID_INPUT', field: 'outcome.kind', message: expect.stringContaining("'unknown' until PayPal has the money"),
    })
    expect((await record(settled)).state).toBe('paid')
  })

  it('is paid with a reference that was saved before', async () => {
    const { id, charge, record, settled } = await open()
    const { providerRef } = settled
    await db.update(purchaseSession).set({ providerRef }).where(eq(purchaseSession.id, id))
    await expect(db.transaction((tx) => recordPurchaseOutcome(tx, config, id, {
      kind: 'pending', provider: 'paypal', providerRef, amountMinor: BigInt(charge.amount), currency: charge.currency,
    }))).resolves.toMatchObject({ state: 'committed', providerRef })
    expect(await record(settled)).toMatchObject({ state: 'paid', providerRef })
  })

  it('says so once when PayPal had sent part of the money back before it was recorded', async () => {
    const { id, charge, record, settled } = await open()
    const partly = { ...settled, refundedAmount: 190 }
    expect((await record(partly)).state).toBe('paid')
    const { orderId, state } = await record(partly)
    expect(state).toBe('paid')
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(`Look at purchase ${id}: it's booked in full, but PayPal had sent back 190 of ${charge.amount} USD`))

    const { items } = (await getOrderFinance(db, system, orderId))!
    const { id: refundId } = await db.transaction((tx) => requestOrderRefund(tx, system, { orderId, operationId: 'REF1', items: [{ itemId: items[0]!.id, amountMinor: 190n }] }))
    await db.transaction((tx) => claimOrderRefundDispatch(tx, refundId))
    await db.transaction((tx) => recordPurchaseRefundOutcome(tx, config, id, refundId, { kind: 'refunded', provider: 'paypal', providerRef: 'REF1', amountMinor: 190n, currency: 'USD' }))
    expect((await db.select().from(ledgerEntries)).map((entry) => entry.delta)).toEqual([BigInt(charge.amount), -190n])
  })

  it('is given up with null, and its stock is free again', async () => {
    const { record, notApproved } = await open()
    expect((await record(notApproved)).state).toBe('unknown')
    expect((await record(null)).state).toBe('cancelled')
    expect((await db.select().from(stockReservation)).map((row) => row.releasedAt !== null)).toEqual([true, true])
  })

  it('says so when money comes after it was cancelled', async () => {
    const { id, record, settled } = await open()
    const cancelled = await record(null)
    expect(await record(null)).toEqual(cancelled)
    expect(console.error).not.toHaveBeenCalled()
    expect(await record(settled)).toEqual(cancelled)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(`Look at purchase ${id}`))
  })
})
