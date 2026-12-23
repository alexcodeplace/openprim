# Commerce checkout

More on the package page: [openprim.net/packages/commerce-checkout](https://openprim.net/packages/commerce-checkout)

The root entrypoint retains the existing authenticated checkout, settlement and recovery
operations. The optional `@openprim/commerce-checkout/purchase` entrypoint composes
complete fixed-price physical purchases through the existing catalog, inventory commitments,
promotions, order finance, ledger accounts, affiliate, manual fulfillment and jobs owners.

## PayPal

With PayPal the buyer approves the payment on PayPal's site, and then you take the money. This is all the code between
`startCheckout` and a delivered order. `paypal` is a `PaypalProvider` with your `merchantId`, and the other names are your
checkout dependencies:

```ts
import { confirmRefund, ingestWebhook, isChargeFailedError, type PaymentProvider, reconcileCharge } from '@openprim/billing'
import { paypalOrderId, type PaypalWebhookEvent } from '@openprim/billing/paypal'
import { buildChargeKey, type CheckoutInput, parseOrderId, settleCheckout, startCheckout } from '@openprim/commerce-checkout'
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
```

An order that fails can't be paid any more. Let the buyer check out again with a new `idempotencyKey`. A new cart and another way
to pay need a new one, too.

Refund with `refundOrder`. When you sent money back at PayPal's own site, call `recordRefund` with that amount before you refund
more. The order and your ledger are right then, and `refundOrder` sends back what's left.

Subscribe your webhook to `CHECKOUT.ORDER.APPROVED`, `CHECKOUT.PAYMENT-APPROVAL.REVERSED`, `PAYMENT.CAPTURE.COMPLETED` and
`PAYMENT.CAPTURE.DENIED` at PayPal. The [billing README](https://openprim.net/packages/billing) says what each result means.

### Purchases

For `/purchase`, set the market's `provider` to `'paypal'`, and charge with the `request` that `claimPurchaseCharge` returns. Save the purchase's ID with PayPal's order ID, in a
table next to `paypal_orders`, so your webhook knows a purchase from a checkout. While the purchase is `committed` or `unknown`,
call `captureOrder` from the return page, the webhook and your timer, and pass its result to this function. Pass `null` after an
error that `isChargeFailedError` recognizes. A PayPal payment is recorded as `unknown` until the money is there, never as
`pending`. `purchaseDeps` is what `preparePurchase` gets:

```ts
import type { PaypalCaptureResult } from '@openprim/billing/paypal'
import { recordPurchaseOutcome } from '@openprim/commerce-checkout/purchase'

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
```

When nobody has approved the payment after a day, pass `null`, too. That cancels the purchase and frees its stock. For a cancelled
purchase, call `readCapture` instead of `captureOrder`. It tells you whether money came, and takes none.

Refund a paid purchase with its `providerRef`, PayPal's ID for the payment. When you sent money back at PayPal's own site, record it
with `requestOrderRefund`, `claimOrderRefundDispatch` and `recordPurchaseRefundOutcome`, with PayPal's ID for the refund.

## Payment webhooks

`makeSettlementDispatch` marks an order paid when its payment covers the total in the order's currency. Pass
`settlementPreflight` too, so the same comparison happens before `ingestWebhook` books the money:

```ts
import { ingestWebhook } from '@openprim/billing'
import { parseOrderId } from '@openprim/commerce-checkout'
import { makeSettlementDispatch } from '@openprim/commerce-checkout/webhook'
import { getOrderById } from '@openprim/commerce-orders'

const paymentWebhook = (request: Request) => ingestWebhook(request, {
  provider: deps.provider, ledger: deps.ledger, db: deps.db, dedupStore,
  dispatch: makeSettlementDispatch(deps),
  settlementPreflight: async (event) => {
    const order = await getOrderById(deps.db, parseOrderId(event.chargeKey), { isAdmin: true })
    const covered = order && BigInt(event.amount) >= order.total && event.currency.toUpperCase() === order.currency.toUpperCase()
    if (covered) return 'accept'
    // The provider won't send it again, so this line is how you hear about the money.
    console.error(`Look at payment ${event.providerRef}: it doesn't cover order ${parseOrderId(event.chargeKey)}`)
    return 'reject'
  },
})
```

## Complete physical purchases

Install the declared optional siblings and apply their owned migrations before
`pushPurchaseSchema`. Register the exported `purchaseDbSchema` with the database adapter.
`preparePurchase` takes an authenticated actor, item quantities, service selections and
optional promotion/credit request. Visitor attribution arrives separately from trusted
middleware. SQL-only customer and vendor adapters return real locked identities and service
configuration. The tax adapter supplies explicit applicable rate/collector evidence. No
client price, commission, paid flag or inferred country/provider establishes authority.
Test tax policies are fixtures, not international tax-compliance declarations.

Preparation commits one original, expiring promise with real stock and promotion holds,
original account principal and a financed order. Its immutable source snapshot is verified
before subsequent mutations. Replays retain original prices, owners and attribution after
catalog/configuration/cookie changes. Eligibility is checked before first commitment,
never used to abandon a genuine payment already in flight.

`claimPurchaseCharge` is single-winner. Submit its provider request outside the transaction;
never retry submission merely because the result is unknown. Preserve actual provider facts
and call `recordPurchaseOutcome` with the original verified identity, amount and currency.
Unknown outcomes retain stock, promotion and credit commitments. A ready purchase may
be cancelled by its buyer. A committed purchase may be cancelled only from definitive
provider evidence, or explicit account mode when no external tender exists.

Settlement consumes original funding and holds, creates actual manual shipments,
and records an existing jobs/outbox event atomically. Register `PURCHASE_CHANGED_EVENT`
with `purchaseChangedEventSchema` in the existing jobs registry. Its handler invokes
`reconcilePurchasePrograms` and the marketplace's separately owned seller reconciliation.
Provider adapters and job delivery remain host integrations, not fake payment or earning
implementations inside routes.

For checkout-attached refunds use `recordPurchaseRefundOutcome`; for manual delivery/pickup
commands use `advancePurchaseShipment`. These thin wrappers acquire shared customer and
purchase locks before calling the existing owner and publishing its real source event in
the same transaction. Do not take a raw order/refund/shipment lock first and then acquire
the customer's lock in an event callback. `queuePurchaseReconciliation` verifies actual
paid/refund/shipment evidence and reuses the original order step/outbox record on replay.

Buyer/admin views omit account targets and provider secrets. Seller shipment permissions
remain in fulfillment; a seller cannot read the buyer's complete purchase through this
entrypoint. Client secrets and provider redirects require an authenticated provider adapter
read; they are never stored in the public purchase view or event payload.

Program rewards use original configured budgets, receipt/signup promises and exact executed
finance refunds. Buyer-confirmed delivery or validated pickup is the configured withdrawal
proof, not a seller's delivery claim. Credit refunds restore principal, not another earning.
Money refunds do not implicitly restock physical quantities. The complete application must
still implement actual identity, provider, seller-account and event-consumer adapters and
pass runtime/browser acceptance.

### Recover a lost preparation response

`getBuyerPurchaseByOperation(q, actor, operationId)` on `/purchase` reads the original
buyer-scoped preparation without creating an order or contacting its provider. Keep the
original operation before requesting preparation. When its reply is lost, read using the
same authenticated buyer and operation instead of generating a replacement key. The result
is the existing validated PurchaseView, or null if that buyer has no matching source.
Administrator roles do not broaden this buyer-only read. Ready, committed and terminal
sources remain their actual states; reading one cannot authorize a second charge.
