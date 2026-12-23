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
import { buildChargeKey, type CheckoutInput, parseOrderId, settleCheckout, startCheckout } from './index.js'
import { failOrder, order, refundIntent } from '@openprim/commerce-orders'
import { executeRefund, type RefundLine, type RefundPort } from '@openprim/commerce-orders/returns'
import { and, eq, inArray, lt } from 'drizzle-orm'
import { boolean, pgTable, text, uuid } from 'drizzle-orm/pg-core'

// Your orders that are paid with PayPal. `paypalId` is PayPal's order, and `done` means paid and delivered.
export const paypalOrders = pgTable('paypal_orders', {
  orderId: uuid('order_id').primaryKey(),
  paypalId: text('paypal_id').unique(),
  done: boolean('done').notNull().default(false),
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
  // Checkout charges through this. It adds your addresses, and saves your order before it asks PayPal, so the timer knows it.
  const provider: PaymentProvider = {
    provider: 'paypal',
    emitsInvoiceOnCharge: false,
    async charge(request) {
      const orderId = parseOrderId(request.chargeKey)
      await db.insert(paypalOrders).values({ orderId }).onConflictDoNothing()
      const charge = () => paypal.charge({
        ...request,
        paypal: {
          returnUrl: `https://shop.example/paypal/return?order=${orderId}`,
          cancelUrl: 'https://shop.example/cart',
        },
      })
      // The same key gets the same PayPal order, so you can ask again after a lost answer.
      const result = await charge().catch(charge)
      if (result.kind === 'requires_client_action') {
        await db.update(paypalOrders).set({ paypalId: result.providerRef }).where(eq(paypalOrders.orderId, orderId))
      }
      return result
    },
    refund: (request) => paypal.refund(request),
    reconcileRefund: (request) => paypal.reconcileRefund(request),
    parseWebhook: (raw, headers) => paypal.parseWebhook(raw, headers),
  }

  const deps = { db, provider, ledger, intentStore, fulfillment }

  // 1. Start every checkout with PayPal here, and send the buyer to `clientSecret`. Without one, show the order's status.
  async function checkout(input: CheckoutInput) {
    const { orderId, clientSecret } = await startCheckout(deps, input)
    if (clientSecret) return { orderId, clientSecret }
    // When PayPal's answer got lost the last time, ask again.
    const [open] = await db.select({ total: order.total, currency: order.currency })
      .from(order).where(and(eq(order.id, orderId), eq(order.status, 'charging')))
    const result = open && await provider.charge({ chargeKey: buildChargeKey(orderId), amount: Number(open.total), currency: open.currency })
    return { orderId, clientSecret: result?.kind === 'requires_client_action' ? result.clientSecret : undefined }
  }

  // 2. PayPal sends the buyer back to `returnUrl`. Call this, then show what `getCheckoutStatus` says. It takes the money, marks
  //    the order paid and delivers it. An order that is paid or failed gets no more money: this only looks whether it came, to
  //    deliver a paid order or to tell you about it.
  async function finishOrder(orderId: string) {
    const [open] = await db.select({ paypalId: paypalOrders.paypalId, status: order.status, total: order.total, currency: order.currency })
      .from(paypalOrders).innerJoin(order, eq(order.id, paypalOrders.orderId)).where(eq(order.id, orderId))
    if (!open?.paypalId || !['charging', 'paid', 'failed'].includes(open.status)) return null
    const chargeKey = buildChargeKey(orderId)
    const request = { chargeKey, providerRef: open.paypalId, amount: Number(open.total), currency: open.currency }
    const result = await (open.status === 'charging' ? paypal.captureOrder(request) : paypal.readCapture(request)).catch((error: unknown) => {
      if (isChargeFailedError(error)) return null
      throw error
    }) ?? { kind: 'failed' as const }
    const book = (payment: { providerRef: string; amount: number; currency: string }) => reconcileCharge(chargeKey, {
      intentStore, ledger, db, resolveChargeOutcome: async () => ({ ...payment, settled: true }),
    })
    if (result.kind === 'settled') {
      await book(result)
      if (open.status === 'failed') {
        console.error(`Look at order ${orderId}: PayPal took money for it after it had failed. Refund it at PayPal, then call finishOrder again`)
        return result
      }
      if (open.status === 'charging' && result.refundedAmount) {
        console.error(`Look at order ${orderId}: PayPal had sent back ${result.refundedAmount} of ${result.amount} ${result.currency} (in minor units). Pass that to recordRefund`)
      }
      await settleCheckout(deps, orderId, result.providerRef, result.amount, result.currency)
      await db.update(paypalOrders).set({ done: true }).where(eq(paypalOrders.orderId, orderId))
    }
    // The money of a failed order came and went back. The books show both.
    if (open.status === 'failed' && result.kind === 'refunded') {
      await book(result)
      await confirmRefund(`refund:${chargeKey}`, result, { ledger, db })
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

  // 4. Run this every few minutes. It finishes payments, deliveries and refunds that a crash, a lost answer or PayPal left open,
  //    and gives up on an order that nobody paid for a day.
  async function finishOpenOrders() {
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)
    const open = await db.select({ id: order.id, status: order.status, updatedAt: order.updatedAt })
      .from(paypalOrders).innerJoin(order, eq(order.id, paypalOrders.orderId))
      .where(and(eq(paypalOrders.done, false), inArray(order.status, ['charging', 'paid']), lt(order.updatedAt, ago(15))))
    for (const { id, status, updatedAt } of open) {
      try {
        const result = await finishOrder(id)
        const unpaid = !result || result.kind === 'requires_client_action'
        if (unpaid && status === 'charging' && updatedAt < ago(24 * 60)) await giveUp(id, 'abandoned')
      } catch (error) {
        console.error(`Order ${id} is still open`, error)
      }
    }
    const refunds = await db.select({ orderId: refundIntent.orderId, lines: refundIntent.lines, operationId: refundIntent.operationId })
      .from(refundIntent).innerJoin(paypalOrders, eq(paypalOrders.orderId, refundIntent.orderId))
      .where(and(eq(refundIntent.status, 'pending'), lt(refundIntent.createdAt, ago(15))))
    for (const { orderId, lines, operationId } of refunds) {
      const same = Object.entries(lines ?? {}).map(([orderLineId, { qty, amount }]) => ({ orderLineId, qty, amount: BigInt(amount) }))
      await refundOrder(orderId, same, operationId!).catch((error) => console.error(`A refund of order ${orderId} is still open`, error))
    }
  }

  // 5. Refund lines, all or some of them. Use one `operationId` for each refund you want, so a repeated call pays once.
  const refundOrder = (orderId: string, lines: RefundLine[], operationId: string) =>
    refundLines(orderId, lines, operationId, (request) => paypal.refund({ ...request, providerChargeId: request.chargeKey }))

  // Tell the shop about a refund you made at PayPal's own site, with PayPal's ID for it. This sends no money.
  async function recordRefund(orderId: string, lines: RefundLine[], paypalRefundId: string) {
    const [{ currency } = { currency: '' }] = await db.select({ currency: order.currency }).from(order).where(eq(order.id, orderId))
    return refundLines(orderId, lines, paypalRefundId, async ({ refundKey, chargeKey, amount }) => (
      { kind: 'refunded', refundKey, chargeKey, providerRef: paypalRefundId, amount, currency }))
  }

  async function refundLines(orderId: string, lines: RefundLine[], operationId: string, send: RefundPort) {
    const result = await executeRefund(db, orderId, lines, send, { isAdmin: true }, { operationId, lookup: paypal })
    if (result.kind === 'refunded') await confirmRefund(result.refundKey, result, { ledger, db })
    return result
  }
  // README end

  return { deps, checkout, finishOrder, paypalWebhook, finishOpenOrders, refundOrder, recordRefund }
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
