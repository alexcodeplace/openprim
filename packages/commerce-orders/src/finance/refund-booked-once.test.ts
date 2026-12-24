import { confirmRefund, confirmRefundFailed } from '@openprim/billing'
import { classifyStripeEvent } from '@openprim/billing/stripe'
import { createPgliteClient } from '@openprim/db/pglite'
import { dbLedger, ledgerEntries } from '@openprim/ledger'
import { pushAccountsSchema } from '@openprim/ledger/accounts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { like, sql } from 'drizzle-orm'
import { claimForCharge } from '../claim-for-charge.js'
import { createOrder } from '../create-order.js'
import {
  bindOrderFinance, claimOrderRefundDispatch, orderFinanceSchema, pushOrderFinanceSchema, recordOrderPayment, recordOrderRefundOutcome, requestOrderRefund,
} from '../finance.js'
import { pushSchema } from '../migrate.js'

const PAYMENT = 'pi_3Nispe2eZvKYlo2C00000001', REFUND = 're_3Nispe2eZvKYlo2C00000002'
const rate = { basisPoints: 1000, jurisdiction: 'test-region', ruleRef: 'test-rule' }
const admin = { userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', capabilities: ['orders.manage'] }
const db = createPgliteClient({ schema: orderFinanceSchema })
beforeAll(async () => {
  await pushSchema(db)
  await pushAccountsSchema(db)
  await pushOrderFinanceSchema(db)
})
beforeEach(async () => { await db.execute(sql`TRUNCATE order_finance_refund_item, order_finance_refund, order_finance_item, order_finance,
  refund_intent, order_line, vendor_split, order_step, "order", ledger_entries CASCADE`) })
afterAll(async () => { await db.$client.close() })

/** A paid purchase of 11.00 with a refund that Stripe has made, and the two places that hear of it. */
async function refundedPurchase() {
  const order = await db.transaction((tx) => createOrder(tx, {
    idempotencyKey: 'purchase-1', buyerRef: { userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, currency: 'EUR', priceMode: 'exclusive',
    subtotal: 1000n, tax: 100n, discount: 0n, total: 1100n,
    lines: [{ variantId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', kind: 'physical', qty: 1, unitPrice: 1000n, lineTotal: 1000n, currency: 'EUR', vendorId: 'seller-a' }],
    splits: [{ vendorId: 'seller-a', amount: 900n, funder: 'vendor' }, { vendorId: null, amount: 200n, funder: 'platform' }],
  }))
  const chargeKey = `charge:${order.id}`
  await db.transaction((tx) => bindOrderFinance(tx, {
    orderId: order.id, chargeKey, provider: 'stripe', externalMinor: 1100n, credit: null,
    items: [{ id: 'goods-a', orderLineId: order.lines[0]!.id, vendorId: 'seller-a', originalNetMinor: 1000n, discountNetMinor: 0n, taxMinor: 100n,
      platformTaxMinor: 100n, vendorShareMinor: 900n, rewardBudgetMinor: 100n, rate }],
  }))
  await db.transaction((tx) => claimForCharge(tx, order.id))
  await db.transaction((tx) => recordOrderPayment(tx, order.id, { kind: 'provider', provider: 'stripe', providerRef: PAYMENT, amountMinor: 1100n, currency: 'EUR', settledAt: new Date() }))
  const { id } = await db.transaction((tx) => requestOrderRefund(tx, admin, { orderId: order.id, operationId: 'form-1', items: [{ itemId: 'goods-a', amountMinor: 1100n }] }))
  const request = (await db.transaction((tx) => claimOrderRefundDispatch(tx, id)))!

  const event = async (status: 'succeeded' | 'failed') => {
    const payload = { id: 'evt_1', type: 'refund.updated', data: { object: { id: REFUND, status, amount: 1100, currency: 'eur', payment_intent: PAYMENT,
      metadata: { platformRefundKey: request.refundKey } } } }
    const client = { paymentIntents: { retrieve: async () => ({ id: PAYMENT, currency: 'eur', metadata: { chargeKey } }) } }
    const event = await classifyStripeEvent(payload as never, client as never)
    if (event.kind !== 'refund' && event.kind !== 'refund_failed') throw new Error(event.kind)
    return event
  }
  return {
    purchase: () => db.transaction((tx) => recordOrderRefundOutcome(tx, id, { kind: 'refunded', provider: 'stripe', providerRef: REFUND, amountMinor: 1100n, currency: 'EUR' })),
    async webhook() {
      const refund = await event('succeeded')
      await confirmRefund(refund.refundKey, refund, { ledger: dbLedger(db) })
    },
    purchaseFails: () => db.transaction((tx) => recordOrderRefundOutcome(tx, id, { kind: 'definite_failure', provider: 'stripe', providerRef: REFUND, code: 'SENT_BACK' })),
    async webhookFails() {
      const refund = await event('failed')
      await confirmRefundFailed(refund.refundKey, refund, { ledger: dbLedger(db) })
    },
  }
}
const refunds = () => db.select({ delta: ledgerEntries.delta }).from(ledgerEntries).where(like(ledgerEntries.idempotencyKey, 'refund:%'))

describe('a refund of a purchase that is also booked from the webhook', () => {
  it.each([
    [['purchase', 'webhook', 'purchase', 'webhook']],
    [['webhook', 'purchase', 'webhook', 'purchase']],
  ] as const)('is booked once: %s', async (order) => {
    const callers = await refundedPurchase()
    for (const name of order) await callers[name]()
    expect(await refunds()).toEqual([{ delta: -1100n }])
    expect(await callers.purchase()).toMatchObject({ state: 'executed', providerRef: REFUND })
  })
})

describe('a refund of a purchase that fails after it succeeded', () => {
  it.each([
    [['purchase', 'purchaseFails', 'webhookFails', 'purchaseFails', 'webhookFails']],
    [['webhook', 'purchase', 'webhookFails', 'purchaseFails']],
    [['purchase', 'webhookFails', 'purchaseFails', 'purchase', 'webhook']],
    [['purchaseFails', 'webhookFails', 'purchase', 'webhook']],
  ] as const)('leaves nothing in the ledger: %s', async (order) => {
    const callers = await refundedPurchase()
    for (const name of order) await callers[name]()
    const entries = await db.select({ delta: ledgerEntries.delta }).from(ledgerEntries).where(like(ledgerEntries.idempotencyKey, 'refund%'))
    expect(entries.map(({ delta }) => delta).sort()).toEqual([-1100n, 1100n])
    expect(await callers.purchase()).toMatchObject({ state: 'failed', providerRef: null, errorCode: 'SENT_BACK' })
  })
})
