// The PayPal example of the README. The tests run it, and paypal-example.test.ts keeps the two the same.
import type { DedupStore, IntentStore, LedgerSeam } from '@openprim/billing'
import type { PaypalProvider } from '@openprim/billing/paypal'
import type { FulfillmentPorts } from '@openprim/commerce-fulfillment'
import type { TransactionalDatabase } from '@openprim/db'
import type { PurchaseComposition, PurchaseDbSchema } from './purchase.js'
import type { CheckoutDbSchema } from './schema.js'
// README
import type { PaypalCaptureResult } from '@openprim/billing/paypal'
import { recordPurchaseOutcome } from './purchase.js'
// README end
// README
import { confirmRefund, ingestWebhook, isChargeFailedError, type PaymentProvider, reconcileCharge } from '@openprim/billing'
import { paypalOrderId, type PaypalWebhookEvent } from '@openprim/billing/paypal'
import { buildChargeKey, parseOrderId, reconcileStuckCharges, settleCheckout } from './index.js'
import { failOrder, order } from '@openprim/commerce-orders'
import { executeRefund, type RefundLine } from '@openprim/commerce-orders/returns'
import { eq } from 'drizzle-orm'
import { pgTable, text, uuid } from 'drizzle-orm/pg-core'

// PayPal's order for each of yours.
export const paypalOrders = pgTable('paypal_orders', {
  orderId: uuid('order_id').primaryKey(),
  paypalId: text('paypal_id').notNull().unique(),
})
// README end

export type PaypalCheckoutSetup = {
  db: TransactionalDatabase<CheckoutDbSchema>
  paypal: PaypalProvider
  ledger: LedgerSeam
  intentStore: IntentStore
  fulfillment: FulfillmentPorts
  dedupStore: DedupStore
}

export function paypalCheckout({ db, paypal, ledger, intentStore, fulfillment, dedupStore }: PaypalCheckoutSetup) {
  // README
  // Checkout charges through this. It adds your addresses, and saves PayPal's order before the buyer sees the approval page.
  const provider: PaymentProvider = {
    provider: 'paypal',
    emitsInvoiceOnCharge: false,
    async charge(request) {
      const orderId = parseOrderId(request.chargeKey)
      const charge = () => paypal.charge({
        ...request,
        paypal: {
          returnUrl: `https://shop.example/paypal/return?order=${orderId}`,
          cancelUrl: 'https://shop.example/cart',
        },
      })
      // The same key gets the same PayPal order, so you can ask again after a lost answer.
      const result = await charge().catch(charge)
      if (result.kind === 'requires_client_action') await db.insert(paypalOrders).values({ orderId, paypalId: result.providerRef })
      return result
    },
    refund: (request) => paypal.refund(request),
    reconcileRefund: (request) => paypal.reconcileRefund(request),
    parseWebhook: (raw, headers) => paypal.parseWebhook(raw, headers),
  }

  // 1. Pass this to `startCheckout`, and send the buyer to the `clientSecret` it returns.
  const deps = { db, provider, ledger, intentStore, fulfillment }

  // 2. PayPal sends the buyer back to `returnUrl`. Call this, then show what `getCheckoutStatus` says. It takes the money, marks
  //    the order paid and delivers it. An order that is paid or failed gets no more money: this only looks whether it came, to
  //    deliver a paid order or to tell you about it.
  async function finishOrder(orderId: string) {
    const [open] = await db.select({ paypalId: paypalOrders.paypalId, status: order.status, total: order.total, currency: order.currency })
      .from(paypalOrders).innerJoin(order, eq(order.id, paypalOrders.orderId)).where(eq(order.id, orderId))
    if (!open || !['charging', 'paid', 'failed'].includes(open.status)) return null
    const chargeKey = buildChargeKey(orderId)
    const request = { chargeKey, providerRef: open.paypalId, amount: Number(open.total), currency: open.currency }
    const result = await (open.status === 'charging' ? paypal.captureOrder(request) : paypal.readCapture(request)).catch((error: unknown) => {
      if (isChargeFailedError(error)) return null
      throw error
    }) ?? { kind: 'failed' as const }
    if (result.kind === 'settled') {
      await reconcileCharge(chargeKey, { intentStore, ledger, db, resolveChargeOutcome: async () => ({ ...result, settled: true }) })
      if (open.status === 'failed') {
        console.error(`Look at order ${orderId}: PayPal took money for it after it had failed. Refund it at PayPal`)
        return result
      }
      if (open.status === 'charging' && result.refundedAmount) {
        await confirmRefund(`refund:${chargeKey}`, { chargeKey, amount: result.refundedAmount, currency: result.currency }, { ledger, db })
      }
      await settleCheckout(deps, orderId, result.providerRef, result.amount, result.currency)
    }
    // The buyer can order again. This order can't be paid any more.
    if (open.status === 'charging' && (result.kind === 'failed' || result.kind === 'refunded')) await giveUp(orderId, result.kind)
    return result
  }

  const giveUp = (orderId: string, reason: string) => db.transaction((tx) => failOrder(tx, orderId, `paypal: ${reason}`))

  // 3. The webhook does the same when the buyer closes the tab, or when PayPal completes the payment later.
  const paypalWebhook = (request: Request) => ingestWebhook(request, {
    provider, dedupStore, ledger, db,
    dispatch: async (event) => {
      const paypalId = paypalOrderId(event)
      const [known] = paypalId ? await db.select().from(paypalOrders).where(eq(paypalOrders.paypalId, paypalId)) : []
      if (!known) return
      const result = await finishOrder(known.orderId)
      // PayPal took the money, but its order doesn't show it yet. After an error PayPal sends the event again.
      const took = event.kind === 'other' && (event.raw as PaypalWebhookEvent).event_type === 'PAYMENT.CAPTURE.COMPLETED'
      if (took && result && result.kind !== 'settled' && result.kind !== 'refunded') {
        throw new Error(`Order ${known.orderId} is ${result.kind}, but PayPal took the money`)
      }
    },
  })

  // 4. Run this every few minutes. It finishes what a crash or a lost answer left open, and gives up on an order after a day.
  async function finishOpenOrders() {
    const { stuck } = await reconcileStuckCharges(deps)
    const old = await reconcileStuckCharges(deps, { olderThanMs: 24 * 60 * 60_000 })
    for (const { id } of stuck) {
      try {
        const result = await finishOrder(id)
        const unpaid = !result || result.kind === 'requires_client_action'
        if (unpaid && old.stuck.some((order) => order.id === id)) await giveUp(id, 'abandoned')
      } catch (error) {
        console.error(`Order ${id} is still open`, error)
      }
    }
  }

  // 5. Refund lines, all or some of them. Use one `operationId` for each refund you want, so a repeated call pays once.
  async function refundOrder(orderId: string, lines: RefundLine[], operationId: string) {
    const result = await executeRefund(
      db, orderId, lines,
      (request) => paypal.refund({ ...request, providerChargeId: request.chargeKey }),
      { isAdmin: true }, { operationId, lookup: paypal },
    )
    if (result.kind === 'refunded') await confirmRefund(result.refundKey, result, { ledger, db })
    return result
  }
  // README end

  return { deps, finishOrder, paypalWebhook, finishOpenOrders, refundOrder }
}

export function paypalPurchases<S extends PurchaseDbSchema>({ db, purchaseDeps }: { db: TransactionalDatabase<S>; purchaseDeps: PurchaseComposition<S> }) {
  // README
  const recordPurchase = (purchaseId: string, result: PaypalCaptureResult | null) => db.transaction(async (tx) => {
    // This locks the purchase. One that is paid or cancelled already comes back as it is.
    const purchase = await recordPurchaseOutcome(tx, purchaseDeps, purchaseId, { kind: 'unknown' })
    if (purchase.state === 'cancelled' && result?.kind === 'settled') {
      console.error(`Look at purchase ${purchaseId}: PayPal took money for it after it was cancelled. Refund it at PayPal`)
    }
    if (purchase.state !== 'unknown') return purchase
    if (result?.kind === 'settled') {
      const paid = await recordPurchaseOutcome(tx, purchaseDeps, purchaseId, { kind: 'paid', evidence: {
        kind: 'provider', provider: 'paypal', providerRef: result.providerRef,
        amountMinor: BigInt(result.amount), currency: result.currency, settledAt: new Date(),
      } })
      if (result.refundedAmount) {
        console.error(`Look at purchase ${purchaseId}: it's booked in full, but PayPal had sent back ${result.refundedAmount} of ${result.amount} ${result.currency} (in minor units)`)
      }
      return paid
    }
    // PayPal is still checking, or the buyer hasn't approved yet.
    if (result && result.kind !== 'refunded') return purchase
    return recordPurchaseOutcome(tx, purchaseDeps, purchaseId, { kind: 'cancelled', source: 'provider', provider: 'paypal', code: result?.kind ?? 'failed' })
  })
  // README end

  return { recordPurchase }
}
