# Commerce checkout

It turns a cart into a paid order, with [Stripe](#stripe), [PayPal](#paypal) or a payment provider of your own. A double click or a repeated webhook still gives one order and one payment, and a timer finishes payments that got stuck.

More on the package page: [openprim.net/packages/commerce-checkout](https://openprim.net/packages/commerce-checkout)

```sh
npm install @openprim/commerce-checkout @openprim/billing @openprim/commerce-fulfillment @openprim/util @openprim/db drizzle-orm
```

For Stripe, install `stripe`, too.

A shop with several sellers uses the purchases of `@openprim/commerce-marketplace` instead.

## PayPal

`@openprim/commerce-checkout/paypal` takes PayPal payments from the first click to the last refund. You wire up five calls:

```ts
import { paypal } from '@openprim/billing/paypal'
import type { CheckoutInput } from '@openprim/commerce-checkout'
import { paypalCheckout } from '@openprim/commerce-checkout/paypal'
import { fulfillOrder } from '@openprim/commerce-fulfillment'
import type { Actor } from '@openprim/util/actor'

const checkout = paypalCheckout({
  db,
  payments: paypal({ clientId, clientSecret, webhookId, merchantId }),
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
export const refundLine = (user: Actor, orderId: string, orderLineId: string, amount: bigint, refundId: string) =>
  checkout.refund(user, orderId, [{ orderLineId, qty: 1, amount }], refundId)
```

Every call reads the order at PayPal and brings yours in line with it. You can repeat a call or run several at once, and a server that
stops halfway leaves nothing behind: the next call goes on from there.

**Set it up.** Run `pushPaymentsSchema(db)` after the installers of your orders, this checkout and the ledger
(`pushAccountsSchema` from `@openprim/ledger/accounts`). It makes one table, `checkout_payment`. At PayPal, subscribe your webhook to
`CHECKOUT.ORDER.APPROVED`, `CHECKOUT.PAYMENT-APPROVAL.REVERSED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`,
`PAYMENT.CAPTURE.REFUNDED` and `PAYMENT.CAPTURE.REVERSED`. Events about subscriptions need a webhook of their own at PayPal, with its own
address and `webhookId`: this one answers them with 200 and does nothing.

**Refunds.** `user` needs the permission `orders.manage`, and your own timers and webhooks pass `system` from `@openprim/util/actor`. Anyone else is told that the order doesn't exist. The money, the order and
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
After a `CheckoutRequestConflictError` take a new one as well: the order of this key is for something else.

## Stripe

`@openprim/commerce-checkout/stripe` has the same calls, so a shop changes its provider in a few lines. You need no stores, no ledger
code and no retries of your own:

```ts
import { stripe } from '@openprim/billing/stripe'
import type { CheckoutInput } from '@openprim/commerce-checkout'
import { stripeCheckout } from '@openprim/commerce-checkout/stripe'
import { fulfillOrder } from '@openprim/commerce-fulfillment'
import type { Actor } from '@openprim/util/actor'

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
export const refundLine = (user: Actor, orderId: string, orderLineId: string, amount: bigint, refundId: string) =>
  checkout.refund(user, orderId, [{ orderLineId, qty: 1, amount }], refundId)
```

- **Set it up** as for PayPal above: `pushPaymentsSchema(db)` makes the table. `report`, `markDelivered` and `RefundOpenError` work the
  same way.
- **Subscribe the webhook** to `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`,
  `refund.created`, `refund.updated`, `refund.failed` and `charge.dispute.funds_withdrawn`. An event about any other payment is answered
  with 200 and does nothing, so payments you take without this checkout need a webhook of their own.
- **A bank debit that bounces** ends its order. After a refused card the buyer can try again.
- **A refund that fails at the bank** later is booked back, and `report` tells you to pay the buyer in another way.

[Order statuses and order history in TypeScript](https://openprim.net/guides/order-statuses-and-history-typescript) has the tables for this checkout and the routes for the buyer's orders. [Full and partial refunds with Stripe and Drizzle](https://openprim.net/guides/full-and-partial-refunds-stripe-drizzle) adds the route for refunds.

### Promo codes and shipping, with both providers

Your server works out what the buyer pays. From the browser come only the code that they typed and how they want it shipped:

```ts
const checkout = stripeCheckout({
  db, payments, deliver,
  // 4.90, or nothing from 50.00 on. Null: the buyer has to choose first.
  shipping: async (tx, { delivery, subtotal, discount }) => {
    if (delivery.service !== 'post') return null
    return subtotal - discount >= 5000n ? 0n : 490n
  },
})

const { promoCode, service } = await request.json()
const input = { cart, buyerRef, currency: 'EUR', buyerCountry: 'DE', promoCode, delivery: { service } }

// The page of the cart. It makes no order, and uses no code up.
const quote = await checkout.quote(input)
// { subtotal: 2000n, discount: 200n, shipping: 490n, tax: 366n, total: 2290n, promo: { ok: true }, currency, priceMode }

// The buyer pays. `total` is what they saw.
await checkout.start({ ...input, total: quote.total, idempotencyKey })
```

- **Promo codes** are the ones of `@openprim/commerce-promotions`. Run its `pushSchema(db)`, and there is nothing else to set up: the
  checkout uses a code up together with the order, and gives it back when nobody pays or when the cart gets a new order.
- **A code that doesn't work** is `promo: { ok: false, reason }` in the quote. `start` throws a `CheckoutValidationError` with the reason
  `PROMO_REJECTED`, and `error.promo` says why. `DELIVERY_REQUIRED` means that `shipping` returned null, and `TOTAL_CHANGED` that the
  total isn't the one you passed any more: `error.total` is the new one, so show it and ask again. When the key has an open order already, another `total` is a
  `CheckoutRequestConflictError`.
- **`shipping` is asked for every order.** `delivery` has whatever fields you pass, and is empty until the buyer chose. Return the price
  as your products have it: with tax, if theirs include it. The tax is the one of the products. It runs in the transaction of the order, so
  read your own tables there and don't wait for a carrier. A `delivery` without `shipping` in your settings is an error.
- **The quote shows amounts like your prices.** When those include tax, so do `subtotal`, `discount` and `shipping`. An order always keeps
  them without tax. The total is the same.
- **Nothing to pay?** With a total of 0 the order is paid at once: `onSettle` runs, it is delivered, and the provider is not asked. `start`
  returns no `clientSecret` then.
- **The checkout doesn't save the address.** Save it yourself before you call `start`, for example with the `idempotencyKey`, because an
  order that costs nothing is delivered before `start` returns.
- **When that delivery fails,** `stripeCheckout` and `paypalCheckout` try it again with `finishOpen`. With `startCheckout` you get a
  `FulfillmentIncompleteError`: call `settleCheckout(deps, error.context.orderId, '')` to try it again.
- **Another code or another way of shipping is another order,** so it needs a new `idempotencyKey`, as a changed cart does.
- Pass `isMember` for codes with `membersOnly`. The checkout knows itself whether it is the first purchase. A buyer uses
  one code with `firstPurchaseOnly`, for one order. That order counts also while it still waits for its money.
- **With several sellers,** a code counts for the products of the shop only, also for its minimum and maximum, and shipping is the shop's.
  For codes and shipping of sellers, use the purchases of `@openprim/commerce-marketplace`.
- **In KWD, BHD, JOD, OMR and TND, and in HUF and TWD with PayPal,** a provider refuses some totals. A percentage is rounded for that. It works
  when your prices include tax and are round themselves.

With `startCheckout`, `shipping` is in `CheckoutDeps` and the quote is `quoteCheckout(deps, input)`.

### Stock, with both providers

Reserve it before the payment. Then sell it or give it back in the transaction that changes the order. Each runs once per order:

```ts
const checkout = stripeCheckout({
  db, payments, deliver,
  onSettle: async (tx, order) => { await sellReserved(tx, order) },
  onFail: async (tx, order) => { await giveBack(tx, order) },
})
```

`tx` is the open transaction, so you can pass it to `consume`, `release` or `dbCart`. Promo codes come back by themselves.

**`start` can refuse before there is an order,** for example with `TOTAL_CHANGED`, and it can answer with the first order of the cart. No
`onFail` runs then. So look after each `start`, also after an error, whether `checkout_request` has an `order_id` for your `idempotencyKey`.
A row can have an empty one: that request had to wait for the first order. If there is no `order_id`, give back what you reserved for this key. And when the key has an order already, don't reserve again.

### One cart, one payment, with both providers

A buyer who presses "pay" in two tabs pays once: before a cart gets a second order, the payment of the first one is ended, or the
first order counts. `cart.id` has to be the ID of the buyer's cart. If your carts have none, set `onePerCart: false`.

A paid order doesn't stop the next one, so take what was bought out of the cart. What the buyer added while they paid stays, also more of the
same product. This is for the cart of `@openprim/commerce-cart`, which you install yourself:

```ts
import { cartReduce } from '@openprim/commerce-cart'
import { dbCart } from '@openprim/commerce-cart/store-db'

const onSettle: CheckoutDeps<typeof schema>['onSettle'] = async (tx, { buyerRef, lines }) => {
  if (!('userId' in buyerRef)) return
  await dbCart(tx).update(buyerRef, (cart) => lines.reduce((left, { variantId, qty }) => {
    const rest = (left.lines.find((line) => line.variantId === variantId)?.qty ?? 0) - qty
    return cartReduce(left, rest > 0 ? { type: 'setQty', variantId, qty: rest } : { type: 'removeLine', variantId })
  }, cart))
}
```

It needs the table `checkout_cart`, which `pushSchema(db)` of this package makes. Run that again if you had the checkout before. **Do you
take PayPal and Stripe?** Make both checkouts with the same `db`, on every server that calls `start`. Then a buyer can change between
them, and one ends the open payment of the other. `start` throws `CheckoutSetupError` when it needs the other one and doesn't find it.

When the provider doesn't answer, or another tab is just paying, `start` throws `PaymentUnclearError`: send the same request again in a
moment. When the first order was paid meanwhile, you get that one, also if the cart is empty by now.

**A second tab can have loaded the cart just before the first one paid.** So for a minute after a payment, `start` with the same goods in the
same cart gives you the paid order and takes no money. A buyer who really wants the same goods again waits that minute.

## Payment webhooks

This part is for a checkout you wire yourself, with `startCheckout`.


`createSettlementDispatch` marks an order paid when its payment covers the total in the order's currency. Pass
`settlementPreflight` too, so the same comparison happens before `ingestWebhook` books the money:

```ts
import { confirmRefund, confirmRefundFailed, ingestWebhook } from '@openprim/billing'
import { parseOrderId } from '@openprim/commerce-checkout'
import { createSettlementDispatch } from '@openprim/commerce-checkout/webhook'
import { getOrderById } from '@openprim/commerce-orders'
import { recordRefundFailed } from '@openprim/commerce-orders/returns'
import { dbLedger } from '@openprim/ledger'
import { system } from '@openprim/util/actor'

const ledger = dbLedger(deps.db)
const paymentWebhook = (request: Request) => ingestWebhook(request, {
  provider: deps.provider, ledger, dedupStore,
  dispatch: async (event) => {
    await createSettlementDispatch(deps)(event)
    // Books what went back, also of a payment that came too late. A refund that you book after `executeRefund` counts once.
    if (event.kind === 'refund') await confirmRefund(event.refundKey, event, { ledger })
    // The bank sent a refund back, maybe weeks later. You have the money again, so pay the buyer in another way.
    if (event.kind === 'refund_failed') {
      await deps.db.transaction(async (tx) => {
        await confirmRefundFailed(event.refundKey, event, { ledger: dbLedger(tx) })
        await recordRefundFailed(tx, { orderId: parseOrderId(event.chargeKey), providerRef: event.providerRef, amount: event.amount })
      })
    }
  },
  settlementPreflight: async (event) => {
    const order = await getOrderById(deps.db, system, parseOrderId(event.chargeKey))
    const covered = order && event.amount >= order.total && event.currency.toUpperCase() === order.currency.toUpperCase()
    if (covered) return 'accept'
    // The provider won't send it again, so this line is how you hear about the money.
    console.error(`Look at payment ${event.providerRef}: it doesn't cover order ${parseOrderId(event.chargeKey)}`)
    return 'reject'
  },
})
```

With Stripe, subscribe your webhook to `refund.updated` and `refund.failed`, too. For an order that belongs to a purchase from several sellers, the
README of `@openprim/commerce-marketplace` has the call.

### One order per cart

A buyer can press "pay" in two tabs, or on the phone and the laptop. Each click makes an order with a payment of its own, and both can
be paid. The browser can't prevent that, so tell your server to:

```ts
const payments = stripe({ secretKey, webhookSecret })

const deps: CheckoutDeps = {
  provider: payments, db, intentStore, fulfillment,
  onePerCart: payments,
  // Money for an order that had ended. Nothing is delivered for it, so send it back.
  onLatePayment: async ({ providerRef, amount, currency }) => {
    await payments.refund({ refundKey: `late-${providerRef}`, providerChargeId: providerRef, amount, currency })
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
- **No answer:** `PaymentUnclearError`, code `PAYMENT_UNCLEAR`. Nothing was started. Send the same request again in a moment, with the same
  `idempotencyKey`, and you get the first order if it was paid meanwhile.
- **Paid less than a minute ago, for the same goods:** you get the first order, as [above](#one-cart-one-payment-with-both-providers).

It needs two things from you. `cart.id` has to be the ID of the buyer's cart, not a new one for each request. And run `pushSchema(db)`
again, or your Drizzle migrations: they make the table `checkout_cart`. Take what was bought out of the cart in `onSettle`, as
[above](#one-cart-one-payment-with-both-providers), because a paid order doesn't stop the next one.

### Payments that fail days later

A bank debit can bounce days after the buyer was done, and a voucher can run out. `createSettlementDispatch` marks the order `failed`
then. After a refused card the order stays open, because the buyer is still there and can try again.

Subscribe your Stripe webhook to `payment_intent.payment_failed` for this, and give back in `onFail` what you held for the order:

```ts
const deps: CheckoutDeps = {
  provider, db, intentStore, fulfillment,
  // Runs once per order, in the transaction that marks it failed.
  onFail: async (tx, order) => {
    await releaseStock(tx, order)
  },
}
```

- **You have a `dispatch` of your own?** When `event.kind === 'payment_failed' && event.onItsWay`, call
  `failCheckout(deps, parseOrderId(event.chargeKey), event.reason)`.
- At Stripe the payment can still be tried again until it's cancelled. The timer in the
  [README of billing](https://openprim.net/packages/billing) cancels it when the charge is open for a day. Money that comes for a
  failed order before that goes to `onLatePayment` or `onProblem`, see above.
- **That timer also finds buyers who never paid.** End their orders there, so that `onFail` gives back what you held. Return `ended()` in
  both places where the timer returns `'failed'`:

  ```ts
  const ended = async () => {
    await failCheckout(deps, parseOrderId(chargeKey), 'abandoned')
    return 'failed' as const
  }
  ```
