# Commerce checkout

More on the package page: [openprim.net/packages/commerce-checkout](https://openprim.net/packages/commerce-checkout)

The root entrypoint retains the existing authenticated checkout, settlement and recovery
operations. The optional `@openprim/commerce-checkout/purchase` entrypoint composes
complete fixed-price physical purchases through the existing catalog, inventory commitments,
promotions, order finance, ledger accounts, affiliate, manual fulfillment and jobs owners.

## PayPal

`@openprim/commerce-checkout/paypal` takes PayPal payments from the first click to the last refund. You wire up five calls:

```ts
import { PaypalProvider } from '@openprim/billing/paypal'
import { type CheckoutUser, paypalCheckout } from '@openprim/commerce-checkout/paypal'
import { fulfillOrder } from '@openprim/commerce-fulfillment'

const checkout = paypalCheckout({
  db,
  payments: new PaypalProvider({ clientId, clientSecret, webhookId, merchantId }),
  deliver: (order) => fulfillOrder(ports, order, { automatic: true }),
  returnUrl: 'https://shop.example/paypal/return',
  cancelUrl: 'https://shop.example/cart',
})

// 1. The buyer wants to pay. Send them to `clientSecret`, the page where they approve it. `input` is what `startCheckout` takes.
export const pay = (input: CheckoutInput) => checkout.start(input)

// 2. The return page. It takes the money and delivers. Show `status`, or send them back to `clientSecret` if there is one.
export const returnPage = (request: Request) => checkout.finish(new URL(request.url).searchParams.get('order') ?? '')

// 3. The webhook, for buyers who close the tab.
export const paypalWebhook = (request: Request) => checkout.webhook(request)

// 4. A timer, every five minutes. It finishes what stayed open, and gives up on an order that nobody paid for a day.
export const timer = () => checkout.finishOpen()

// 5. A refund. `user` is who asks, as your sign-in returns them. Each refund has its own ID, so a repeated call pays once.
export const refundLine = (user: CheckoutUser, orderId: string, orderLineId: string, amount: bigint, refundId: string) =>
  checkout.refund(user, orderId, [{ orderLineId, qty: 1, amount }], refundId)
```

Every call reads the order at PayPal and brings yours in line with it. You can repeat a call or run several at once, and a server that
stops halfway leaves nothing behind: the next call goes on from there.

**Set it up.** Run `pushPaymentsSchema(db)` after the installers of your orders, this checkout and the ledger
(`pushAccountsSchema` from `@openprim/ledger/accounts`). It makes one table, `checkout_payment`. At PayPal, subscribe your webhook to
`CHECKOUT.ORDER.APPROVED`, `CHECKOUT.PAYMENT-APPROVAL.REVERSED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`,
`PAYMENT.CAPTURE.REFUNDED` and `PAYMENT.CAPTURE.REVERSED`. Events about subscriptions need a webhook of their own at PayPal, with its own
address and `webhookId`: this one answers them with 200 and does nothing.

**Refunds.** `user` needs `orders.manage` in `capabilities`. Anyone else is told that the order doesn't exist. The money, the order and
the ledger change together. After a `RefundOpenError` the refund is saved and the timer finishes it, so don't send the money by hand
as well. If PayPal refuses it in the end, `report` tells you. Every other error means that nothing was sent; ask again with a new ID.
`checkout_payment.refunded_by` has the user who asked for each refund.

PayPal can hold a refund for some days. Until then `refund` says `pending`, and the timer books it when PayPal is done.

When PayPal doesn't have a refund after a day, it isn't sent again. `refund` keeps saying `pending`, and `report` gives you its ID.
Look at the payment at PayPal. If the refund is on its way there, wait. Otherwise save what you see:

```ts
import { resolvePendingRefund } from '@openprim/commerce-orders/returns'

await resolvePendingRefund(db, { intentId, outcome: { status: 'refunded', providerRef: paypalRefundId } })
await resolvePendingRefund(db, { intentId, outcome: { status: 'not_sent' } }) // then refund again with a new ID
```

**Refunds you make at PayPal's own site** are read from PayPal and booked, for the whole order. The next `refund` counts them, so
nobody gets more than they paid. If one comes before the delivery, you decide what the buyer still gets. Deliver that yourself, then
call `checkout.markDelivered(user, orderId)`. After that, nothing of the order is delivered by itself.

**What needs a person** goes to `report`, which is `console.error` unless you pass your own, and stays in `checkout_payment.note`:

```sql
SELECT order_id, note FROM checkout_payment WHERE note IS NOT NULL;
```

An order that failed can't be paid any more. Let the buyer check out again with a new `idempotencyKey`. A new cart needs a new one, too.

### Purchases

For `/purchase`, set the market's `provider` to `'paypal'`, and charge with the `request` that `claimPurchaseCharge` returns. Save the
purchase's ID with PayPal's order ID in a table of your own. While the purchase is `committed` or `unknown`, call `captureOrder` from the
return page, the webhook and your timer, and save its result:

```ts
import { recordPaypalPurchase } from '@openprim/commerce-checkout/paypal/purchase'

const purchase = await recordPaypalPurchase({ db, purchaseDeps }, purchaseId, result)
```

`purchaseDeps` is what `preparePurchase` gets. Pass `null` as the result after an error that `isChargeFailedError` recognizes, and when
nobody approved the payment for a day. That cancels the purchase and frees its stock. A PayPal payment is recorded as `unknown` until
the money is there, never as `pending`.

For a cancelled purchase, call `readCapture` instead of `captureOrder`. It tells you whether money came, and takes none. Refund a paid
purchase with its `providerRef`, PayPal's ID for the payment. When you sent money back at PayPal's own site, record it with
`requestOrderRefund`, `claimOrderRefundDispatch` and `recordPurchaseRefundOutcome`, with PayPal's ID for the refund.

## Stripe

`@openprim/commerce-checkout/stripe` has the same calls, so a shop changes its provider in a few lines. You need no stores, no ledger
code and no retries of your own:

```ts
import { stripe } from '@openprim/billing/stripe'
import { stripeCheckout } from '@openprim/commerce-checkout/stripe'
import { fulfillOrder } from '@openprim/commerce-fulfillment'

const checkout = stripeCheckout({
  db,
  payments: stripe({ secretKey, webhookSecret }),
  deliver: (order) => fulfillOrder(ports, order, { automatic: true }),
})

// 1. The buyer wants to pay. Give `clientSecret` to Stripe's form.
export const pay = (input: CheckoutInput) => checkout.start(input)

// 2. The page after the payment. Show `status`. With a `clientSecret`, the buyer still has to pay.
export const thankYou = (orderId: string) => checkout.finish(orderId)

// 3. The webhook.
export const stripeWebhook = (request: Request) => checkout.webhook(request)

// 4. A timer, every five minutes. An order that nobody paid for a day is cancelled at Stripe and then ended.
export const timer = () => checkout.finishOpen()

// 5. A refund, as with PayPal.
export const refundLine = (user: CheckoutUser, orderId: string, orderLineId: string, amount: bigint, refundId: string) =>
  checkout.refund(user, orderId, [{ orderLineId, qty: 1, amount }], refundId)
```

- **Set it up** as for PayPal above: `pushPaymentsSchema(db)` makes the table. `report`, `markDelivered` and `RefundOpenError` work the
  same way.
- **Subscribe the webhook** to `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`,
  `refund.created`, `refund.updated`, `refund.failed` and `charge.dispute.funds_withdrawn`. An event about any other payment is answered
  with 200 and does nothing, so payments you take without this checkout need a webhook of their own.
- **A bank debit that bounces** ends its order. After a refused card the buyer can try again.
- **A refund that fails at the bank** later is booked back, and `report` tells you to pay the buyer in another way.

### Stock and vouchers, with both providers

Reserve them before the payment. Then sell or give them back in the transaction that changes the order. Each runs once per order:

```ts
const checkout = stripeCheckout({
  db, payments, deliver,
  onSettle: async (tx, order) => { await sellReserved(tx, order) },
  onFail: async (tx, order) => { await giveBack(tx, order) },
})
```

### One cart, one payment, with both providers

A buyer who presses "pay" in two tabs pays once: before a cart gets a second order, the payment of the first one is ended, or the
first order counts. `cart.id` has to be the ID of the buyer's cart. If your carts have none, set `onePerCart: false`. Empty the cart when
its order is paid, because a paid order doesn't stop the next one.

It needs the table `checkout_cart`, which `pushSchema(db)` of this package makes. Run that again if you had the checkout before. **Do you
take PayPal and Stripe?** Make both checkouts with the same `db`, on every server that calls `start`. Then a buyer can change between
them, and one ends the open payment of the other. `start` throws `CheckoutSetupError` when it needs the other one and doesn't find it.

When the provider doesn't answer, `start` throws `PaymentUnclearError`: send the same request again in a moment.

## Payment webhooks

This part is for a checkout you wire yourself, with `startCheckout`.


`makeSettlementDispatch` marks an order paid when its payment covers the total in the order's currency. Pass
`settlementPreflight` too, so the same comparison happens before `ingestWebhook` books the money:

```ts
import { confirmRefund, ingestWebhook } from '@openprim/billing'
import { parseOrderId } from '@openprim/commerce-checkout'
import { makeSettlementDispatch } from '@openprim/commerce-checkout/webhook'
import { getOrderById } from '@openprim/commerce-orders'

const paymentWebhook = (request: Request) => ingestWebhook(request, {
  provider: deps.provider, ledger: deps.ledger, db: deps.db, dedupStore,
  dispatch: async (event) => {
    await makeSettlementDispatch(deps)(event)
    // Books what went back, also of a payment that came too late. A refund that you book after `executeRefund` counts once.
    if (event.kind === 'refund') await confirmRefund(event.refundKey, event, { ledger: deps.ledger, db: deps.db })
  },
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

### One order per cart

A buyer can press "pay" in two tabs, or on the phone and the laptop. Each click makes an order with a payment of its own, and both can
be paid. The browser can't prevent that, so tell your server to:

```ts
const payments = stripe({ secretKey, webhookSecret })

const deps: CheckoutDeps = {
  provider: payments, ledger, db, intentStore, fulfillment,
  onePerCart: payments,
  // Money for an order that had ended. Nothing is delivered for it, so send it back.
  onLatePayment: async ({ providerRef, amount }) => {
    await payments.refund({ refundKey: `late-${providerRef}`, providerChargeId: providerRef, amount })
  },
  // A second payment for an order. A person looks at both and sends one back.
  onProblem: ({ message }) => tellStaff(message),
}
```

**Set `onProblem`, also without `onePerCart`,** and pass the same function to `ingestWebhook`. Without it, only your error log says that a
buyer paid for nothing. It also gets money for an order that had ended when you leave out `onLatePayment`. One payment can have several IDs,
such as `pi_1` and `ch_1`. Only two payment intents of Stripe count as two payments. Anything else is an `OrderChargeConflictError`.

Before a cart gets a second order, `startCheckout` asks how the first payment is:

- **Paid, or on its way:** you get the first order, without a `clientSecret`. Show its status.
- **Still open:** it's cancelled at the provider and the first order fails, so `onFail` runs. Then the new one starts. The first tab gets
  an error from Stripe's form and can start again.
- **No answer:** `PaymentUnclearError`, code `PAYMENT_UNCLEAR`. Nothing was started. Send the same request again in a moment.

It needs two things from you. `cart.id` has to be the ID of the buyer's cart, not a new one for each request. And run `pushSchema(db)`
again, or your Drizzle migrations: they make the table `checkout_cart`. Empty the cart when its order is paid, because a paid order
doesn't stop the next one.

### Payments that fail days later

A bank debit can bounce days after the buyer was done, and a voucher can run out. `makeSettlementDispatch` marks the order `failed`
then. After a refused card the order stays open, because the buyer is still there and can try again.

Subscribe your Stripe webhook to `payment_intent.payment_failed` for this, and give back in `onFail` what you held for the order:

```ts
const deps: CheckoutDeps = {
  provider, ledger, db, intentStore, fulfillment,
  // Runs once per order, in the transaction that marks it failed.
  onFail: async (tx, order) => {
    await releaseStock(tx, order)
    await releaseVoucher(tx, order)
  },
}
```

- **You have a `dispatch` of your own?** When `event.kind === 'payment_failed' && event.onItsWay`, call
  `failCheckout(deps, parseOrderId(event.chargeKey), event.reason)`.
- **The order is from `preparePurchase`?** Call `recordPurchaseOutcome` for its purchase instead, with
  `{ kind: 'cancelled', source: 'provider', provider: 'stripe', code: 'PAYMENT_FAILED' }`. That gives back the stock, the promotion
  and the credit.
- At Stripe the payment can still be tried again until it's cancelled. The timer in the
  [README of billing](https://openprim.net/packages/billing) cancels it when the charge is open for a day. Money that comes for a
  failed order before that goes to `onLatePayment` or `onProblem`, see above.
- **That timer also finds buyers who never paid.** End their orders there, so that `onFail` gives back what you held:

  ```ts
  if (payment ? payment.status === 'canceled' : old) {
    await failCheckout(deps, parseOrderId(chargeKey), 'abandoned')
    return 'failed'
  }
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
