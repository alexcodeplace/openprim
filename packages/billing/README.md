# `@openprim/billing`

Take payments through Stripe or PayPal with the same calls, refund all or part of them, and charge a saved card later. A webhook that comes twice counts once.

More on the package page: [openprim.net/packages/billing](https://openprim.net/packages/billing)

```sh
npm install @openprim/billing @openprim/ledger @openprim/db drizzle-orm stripe
```

`stripe` is only for `@openprim/billing/stripe`. Update `ledger` together with `billing`: your package manager
tells you when yours is too old, but doesn't install it for you. `db` below is a client of `@openprim/db`.

## The ledger

Payments and refunds are booked in your ledger, each one once. It knows its database, so the calls here take only `ledger`:

```ts
import { dbLedger } from '@openprim/ledger'

const ledger = dbLedger(db) // in a transaction of yours: dbLedger(tx)
```

A ledger of your own has `append(entry)`. Hand over all fields to `appendEntry`: `sameAs` says where the same money may be booked already.

## Amounts

An amount is a bigint in the smallest unit of its currency: `5000n` is 50.00 EUR, 5000 JPY or 5.000 KWD. That is so in every call, event
and package.

- **Stripe counts ISK and UGX with two decimals, which they don't have.** For 5000 ISK it wants 500000. The calls here do that for you, also
  for what Stripe answers, so `5000n` is 5000 ISK. Don't multiply yourself.
- Stripe takes BHD, JOD, KWD, OMR and TND only when the last digit is 0. Another amount is an `InvalidAmountError`, and nothing is sent.
- PayPal takes HUF and TWD only without decimals: `120000n` is 1200 HUF, and `120001n` is an error. It has no ISK, UGX or KWD.
- **`checkAmount(amount, currency)` of a provider throws for an amount that it can never take.** `settleCharge` and the checkout call it before
  they save anything. If you make orders yourself, call it before that. A provider of your own can have it, too.
- **`JSON.stringify` refuses a bigint.** Write `event.amount.toString()` into a job or a log, and read it with `BigInt()`.

## Remember charges and webhooks

`settleCharge` needs a place to save each charge before the provider hears of it. So a crash neither loses a payment nor takes it
twice. `ingestWebhook` needs a place to remember events, because providers send them more than once. Both can be your Postgres:

```ts
import { dbIntents, dbWebhookEvents, pushSchema } from '@openprim/billing/store-db'

await pushSchema(db) // creates the two tables, once
const intentStore = dbIntents(db)
const dedupStore = dbWebhookEvents(db)
```

With Drizzle Kit, export `chargeIntents` and `webhookEvents` from your schema file instead of calling `pushSchema`. Pass your
database to the stores, not a transaction: what they save has to stay when something after it fails. This path needs
`npm install drizzle-orm`.

### Charges that stayed open

After a crash or a lost answer nobody knows whether a charge was paid, so it stays open. Some buyers also never finish. A timer asks
the provider and settles it. With Stripe, for example:

```ts
import { reconcileOpenCharges } from '@openprim/billing/store-db'

const DAY = 24 * 60 * 60_000

// Run this every few minutes. `payments` is your Stripe provider, and `stripe` is Stripe's own client, which can search.
const finishOpenCharges = () => reconcileOpenCharges({
  db, ledger,
  async resolveChargeOutcome({ chargeKey, openSince }) {
    const old = Date.now() - openSince.getTime() > DAY
    const { data: [found] } = await stripe.paymentIntents.search({ query: `metadata['chargeKey']:'${chargeKey}'` })
    if (!found) return old ? 'failed' : null
    const payment = { chargeKey, providerRef: found.id }
    let now = await payments.readCharge(payment)
    // Nobody paid for a day. Cancel it first, so that nobody can pay it later. A voucher or a bank transfer is `pending`, and has days.
    if (old && now.kind === 'requires_client_action') now = await payments.cancelCharge(payment)
    if (now.kind === 'cancelled') return 'failed'
    return now.kind === 'settled' || now.kind === 'refunded' ? { settled: true, ...now } : null
  },
})
```

- **It takes up to 100 charges, one at a time.** The ones it never looked at come first, so a new crash doesn't wait for old
  charges. The next run goes on with the ones it looked at longest ago. Change the number with `{ limit: 500 }` as the second
  argument.
- **`'failed'` closes a charge for good.** Say that only when nobody can pay it any more. On `null` the charge stays open.
- **The timer closes the charge, and not your order.** End the order before you return `'failed'`, because the timer doesn't look at that
  charge again. For an order of `@openprim/commerce-checkout`, call `failCheckout`.
- An error goes to `console.error`, or to your `onError`. That charge stays open, and the others get their turn.

**Keep the `chargeKey` until you know how the charge ended.** After a lost connection, or an error with the code
`CHARGE_INTENT_PENDING`, the money may be on its way, so wait for the timer. Only when the provider clearly said no, close the
charge with `intentStore.markIntentFailed(chargeKey)` and use a new key. `isChargeFailedError` recognizes that for PayPal.

### Webhook events

- **More than one webhook address?** Give each its own name: `dbWebhookEvents(db, { name: 'shop' })`. Stripe sends an event to all of
  them with the same ID, and without a name the first one finishes it for all. Don't change a name later, or finished events run
  again.
- **A slow `dispatch`?** An event that never finished can run again after five minutes. If yours can take longer, set more:
  `dbWebhookEvents(db, { claimMs: 15 * 60_000 })`.

Look at the events that never finished now and then. After three days, Stripe and PayPal stop sending them, and you can send them
again from their dashboards:

```sql
SELECT event_id FROM webhook_events
WHERE processed_at IS NULL AND (claimed_at IS NULL OR claimed_at < now() - interval '5 minutes')
  AND event_id !~ ':(settlement|refund|refund_failed|delivery):';
```

The last line leaves out the rows that aren't events. Each payment, refund and delivery has a row too, so that two events about the
same payment reach your `dispatch` once.

### What you may delete

Finished events, once nobody can send them again. If one comes after that, it runs again. Stripe lets you send an event again for up
to 30 days, so 90 days are safe:

```sql
DELETE FROM webhook_events WHERE processed_at < now() - interval '90 days';
```

Keep `charge_intents` as long as the orders. When a settled charge is gone, its key can charge again.

## PayPal

A PayPal payment has two steps. The buyer approves it on PayPal's site, then you take the money with `captureOrder`.

```ts
import { paypal as openprimPaypal } from '@openprim/billing/paypal'

const paypal = openprimPaypal({
  clientId, clientSecret, webhookId,
  merchantId, // Set this. Without it, a payment to another account can count as paid.
})
```

Here's the whole flow with Drizzle, from the button to the paid order. Your `orders` table needs an `id`, a `total`
(`1250n` is 12.50), a `currency` and a `status` that says `waiting` until the order is paid. `db` is your `@openprim/db`
database, and `dedupStore` is `dbWebhookEvents(db)` from above.

```ts
import { and, eq, getTableColumns, inArray, isNotNull, sql, type SQL } from 'drizzle-orm'
import { bigint, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import { confirmRefund, confirmSettlement, ingestWebhook, isChargeFailedError } from '@openprim/billing'
import { paypalOrderId, type PaypalWebhookEvent } from '@openprim/billing/paypal'
import { dbLedger } from '@openprim/ledger'

// One row for each time a buyer starts to pay. `review` means that a person has to look at it: the money came for an order
// that had changed, or was paid or cancelled already.
export const payments = pgTable('payments', {
  key: text('key').primaryKey(),
  orderId: text('order_id').notNull().references(() => orders.id),
  amount: bigint('amount', { mode: 'bigint' }).notNull(), // 1250n is 12.50
  currency: text('currency').notNull(),
  paypalId: text('paypal_id').unique(),
  status: text('status').notNull().default('waiting'), // later paid, failed, refunded or review
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('one_waiting_payment').on(table.orderId).where(sql`status = 'waiting'`)])

// The order wants money: it's waiting, and no earlier payment of it needs a look.
const wantsMoney = sql<boolean>`${orders.status} = 'waiting' AND NOT EXISTS (
  SELECT 1 FROM payments AS other WHERE other.order_id = ${orders.id} AND other.status = 'review')`
// Payments that can still get money. `wanted` says whether the order wants exactly this one.
const findPayments = (where?: SQL) => db
  .select({
    ...getTableColumns(payments),
    wanted: sql<boolean>`${wantsMoney} AND ${payments.status} = 'waiting' AND ${payments.amount} = ${orders.total} AND ${payments.currency} = ${orders.currency}`,
  })
  .from(payments)
  .innerJoin(orders, eq(orders.id, payments.orderId))
  .where(and(isNotNull(payments.paypalId), inArray(payments.status, ['waiting', 'failed']), where))
type Payment = Awaited<ReturnType<typeof findPayments>>[number]

// 1. The buyer clicks your button. Send them to `clientSecret`, the approval page at PayPal.
async function startPayment(orderId: string) {
  const earlier = await finishOrder(orderId)
  if (earlier && earlier.kind !== 'failed' && earlier.kind !== 'refunded') return earlier

  const [order] = await db.select().from(orders).where(and(eq(orders.id, orderId), wantsMoney))
  if (!order) throw new Error('This order is not waiting for a payment')
  // Save the payment before PayPal hears of it. After a double click or a lost answer, this finds the same row again.
  await db.insert(payments).values({ key: crypto.randomUUID(), orderId, amount: order.total, currency: order.currency }).onConflictDoNothing()
  const [payment] = await db.select().from(payments).where(and(eq(payments.orderId, orderId), eq(payments.status, 'waiting')))
  if (!payment) throw new Error('This payment has just ended. Try again')
  const result = await paypal.charge({
    chargeKey: payment.key,
    amount: payment.amount,
    currency: payment.currency,
    paypal: {
      returnUrl: `https://shop.example/paypal/return?order=${orderId}`,
      cancelUrl: 'https://shop.example/cart',
    },
  })
  if (result.kind !== 'requires_client_action') throw new Error('PayPal returned no approval page')
  await db.update(payments).set({ paypalId: result.providerRef }).where(eq(payments.key, payment.key))
  return result
}

// 2. PayPal sends the buyer back to `returnUrl`. Call this, and send them to `clientSecret` if they have to approve first.
//    Otherwise, also on null, show the order's status: money can come for an order that had changed.
async function finishOrder(orderId: string) {
  const [payment] = await findPayments(and(eq(payments.orderId, orderId), eq(payments.status, 'waiting')))
  return payment ? finishPayment(payment) : null
}

// 3. The webhook does the same when the buyer closes the tab, or when PayPal completes the payment later. Money can come
//    for a payment that had failed, so it looks at those too.
const paypalWebhook = (request: Request) => ingestWebhook(request, {
  provider: paypal, dedupStore, ledger: dbLedger(db),
  dispatch: async (event) => {
    const paypalId = paypalOrderId(event)
    const [payment] = paypalId ? await findPayments(eq(payments.paypalId, paypalId)) : []
    if (!payment) return
    const { kind } = await finishPayment(payment)
    // PayPal took the money, but its order doesn't show it yet. After an error PayPal sends the event again.
    const took = event.kind === 'other' && (event.raw as PaypalWebhookEvent).event_type === 'PAYMENT.CAPTURE.COMPLETED'
    if (took && kind !== 'settled' && kind !== 'refunded') throw new Error(`Payment ${payment.key} is ${kind}, but PayPal took the money`)
  },
})

// 4. Run this every few minutes. It finishes what a crash or a lost answer left open, one payment at a time.
async function finishOpenPayments() {
  const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60_000)
  for (const payment of await findPayments(eq(payments.status, 'waiting'))) {
    const result = await finishPayment(payment).catch((error: unknown) => console.error(`Payment ${payment.key} is still open`, error))
    const open = !result || result.kind === 'pending' || result.kind === 'requires_client_action'
    if (!open || payment.createdAt > monthAgo) continue
    console.error(`Look at payment ${payment.key}: PayPal hasn't finished it in a month`)
    await db.update(payments).set({ status: 'failed' }).where(and(eq(payments.key, payment.key), eq(payments.status, 'waiting')))
  }
}

async function finishPayment({ key, orderId, paypalId, amount, currency, wanted }: Payment) {
  const request = { chargeKey: key, providerRef: paypalId!, amount, currency }
  // When the order doesn't want the money, take none. Only look whether it came already.
  const result = await (wanted ? paypal.captureOrder(request) : paypal.readCapture(request)).catch((error: unknown) => {
    if (isChargeFailedError(error)) return null
    throw error
  }) ?? { kind: 'failed' as const }
  if (result.kind === 'pending' || result.kind === 'requires_client_action') return result

  // All of this is saved or none of it. After a crash the payment still waits, and the timer comes back to it.
  await db.transaction(async (tx) => {
    if (result.kind !== 'settled') {
      await tx.update(payments).set({ status: result.kind }).where(and(eq(payments.key, key), eq(payments.status, 'waiting')))
      return
    }
    const [news] = await tx.update(payments).set({ status: 'paid' })
      .where(and(eq(payments.key, key), inArray(payments.status, ['waiting', 'failed']))).returning()
    if (!news) return
    await confirmSettlement(key, result, { ledger: dbLedger(tx) })
    if (result.refundedAmount) {
      await confirmRefund(`refund:${key}`, { chargeKey: key, amount: result.refundedAmount, currency }, { ledger: dbLedger(tx) })
    }
    const [paid] = await tx.update(orders).set({ status: 'paid' })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'waiting'), eq(orders.total, amount), eq(orders.currency, currency))).returning()
    if (paid) return
    await tx.update(payments).set({ status: 'review' }).where(eq(payments.key, key))
    console.error(`Look at payment ${key}: its order was cancelled, changed or paid already`)
  })
  return result
}
```

`captureOrder` compares the amount and currency with your order before it takes the money, and again before it reports
`settled`. Call it as often as you like, from all these places at once. PayPal takes the money once, and every call returns
that same payment:

- `settled`: the money is yours, in the amount and currency you asked for. Keep `providerRef`, it's the
  `providerChargeId` for a refund. If you've refunded a part in PayPal's dashboard already, `refundedAmount` says how much.
- `refunded`: the buyer paid and got everything back, so the order isn't paid.
- `requires_client_action`: the buyer hasn't approved yet, or has to pick another way to pay. Send them to `clientSecret`.
- `pending`: PayPal is still checking the payment. The webhook tells you when it's done.

It throws an error that `isChargeFailedError` recognizes when this payment can't succeed any more. The next click starts a
new one with a new key. It throws other errors as they are, and the payment stays open.

`readCapture` takes no money. It tells you what PayPal has taken for an order so far, or `null`.

A refund names the charge and PayPal's ID for the payment:

```ts
await paypal.refund({ refundKey, refundId, chargeKey: payment.key, providerChargeId, amount: 500n, currency: 'EUR' })
```

PayPal keeps the charge key with the payment, also for a hold and for a saved payment method. A refund for the payment of another charge
is an error, and nothing is sent. When a payment wasn't made with this package, PayPal has no charge key for it: add `madeElsewhere: true`.
If you save only PayPal's ID, pass it as `chargeKey`, too.

Before you cancel an order, call `finishOrder`. Go ahead unless it returns `settled` or `pending`, and only change an order
that's still waiting: `UPDATE orders SET status = 'cancelled' WHERE id = … AND status = 'waiting'`.

When you see "Look at payment" in your log, compare the payment with its order and decide:

- You keep the money: set the payment to `paid`, and set the order to `paid` too.
- You send it back: refund it, book the refund with `confirmRefund`, and set the payment to `refunded`.

Until then, the flow takes no more money for that order.

Subscribe your webhook to these events at PayPal. `paypalOrderId` finds the order in all of them:

| Event | What it means |
| --- | --- |
| `CHECKOUT.ORDER.APPROVED` | The buyer approved. You have three hours to take the money, unless your PayPal account says otherwise. |
| `PAYMENT.CAPTURE.COMPLETED` | PayPal took the money. `captureOrder` compares amount and currency before you mark the order paid. |
| `PAYMENT.CAPTURE.DENIED` | PayPal refused a payment it was checking. |
| `CHECKOUT.PAYMENT-APPROVAL.REVERSED` | The approval ran out. |

### Subscriptions of PayPal, call by call

To keep subscriptions in your database, use [`dbSubscriptions`](#subscriptions). It makes these calls for you.

```ts
// The buyer subscribes. Send them to `approvalUrl`, where they agree.
const { id, approvalUrl } = await paypal.createSubscription({ planId, customId: accountId, idempotencyKey, returnUrl, cancelUrl })

// Their page: how it is now, what it costs, and when PayPal takes the next payment.
const { state, recurringPrices, nextBillingAt } = await paypal.getSubscription(id)

// They stop.
await paypal.cancelSubscription({ subscriptionId: id, reason: 'Canceled by the customer', idempotencyKey: cancelKey })
```

`suspendSubscription` and `activateSubscription` take the same as `cancelSubscription`. `reviseSubscription` changes the plan or the price,
and `listSubscriptionTransactions` lists the payments. Errors are `PaypalSubscriptionError`.

### Payments of a subscription

Subscribe your webhook to `PAYMENT.SALE.COMPLETED` and `PAYMENT.SALE.REFUNDED` too. `ingestWebhook` books each payment, and
you book the refunds:

```ts
dispatch: async (event) => {
  if (event.kind === 'settlement') await extendAccess(event.subscriptionId, event.paidAt)
  if (event.kind === 'refund') await confirmRefund(event.refundKey, event, { ledger })
}
```

- The message only says which payment or refund it is about. Everything else is read from PayPal's API, with the credentials of the
  provider. When that isn't possible the answer is 500, nothing is booked, and PayPal sends the message again for three days. A
  message from PayPal's webhook simulator always ends that way, because its payment doesn't exist.
- `subscriptionId` says which subscription was paid. `chargeKey` is PayPal's ID for the payment, like `providerRef`. A refund has the
  same ID in `providerChargeId`, so save it with the payment.
- Do you compare payments in `settlementPreflight`? Find the subscription by `event.subscriptionId` there.
- `refundSale` takes every currency that PayPal takes for a subscription. A wrong amount or currency is a `definite_failure`, and nothing is sent.
- `refundSale` returns the `refundKey` that the webhook has for the same refund. Book it there, in the webhook, or in both. It
  counts once when you pass all of this:

  ```ts
  const result = await paypal.refundSale({ providerChargeId, amountMinor, currency, refundKey: requestKey })
  if (result.kind === 'confirmed') {
    await confirmRefund(result.refundKey!, {
      chargeKey, amount: result.amountMinor, currency: result.currency,
      providerRef: result.providerRefundId, providerChargeId, requestKey,
    }, { ledger })
  }
  ```

  Choose keys of letters, digits and hyphens, up to 38 of them. PayPal then keeps the key with the refund, and the event has it as
  `requestKey`. So the refund counts once too when you book the answer under your own key.
- Any other event has the kind `other`, and `raw` is what the message says. Read the subscription with `getSubscription`
  before you give access.

## What `ingestWebhook` takes

- A payment or refund reaches `dispatch` once, also when the provider reports it in several events. Your dedup store gets two IDs
  for such an event: the event's own, and one for the payment or refund that starts like `stripe:refund:` and has at most 64
  characters. For PayPal there is a third one, for the delivery. So its ID column has to be text, for 64 characters or more.
- A payment that failed is a `payment_failed` event, and nothing is booked. When `event.onItsWay` is true, the buyer was done and the
  money should have come later, such as a bank debit that bounced. End the order then. When it's false, as after a refused card, the
  buyer can try again. For Stripe, subscribe your webhook to `payment_intent.payment_failed`.
- PayPal's messages can be four days old, and one delivery belongs to one event. `PAYMENT.CAPTURE.REFUNDED` has the refund in
  `raw.resource` as PayPal's API has it, so `paypalEventRefund` and `paypalCaptureId` read that.
- Stripe events of connected accounts are `other`, and so are test events when your key is a live one. If you take payments
  directly on connected accounts, look at `event.raw` in `dispatch` and book them yourself.
- A message can have up to one mebibyte. A larger one is answered with 413.

**Does the check of Stripe's signature fail?** [Stripe webhook: "No signatures found matching the expected signature"](https://openprim.net/guides/stripe-webhook-no-signatures-found-nextjs-hono) has the reasons, and the webhook for Next.js, Hono and Express.

**A buyer can pay twice,** for example in two tabs. The first payment of a charge key counts. Pass `onProblem` to get the second one, and
let a person decide what goes back:

```ts
import type { PaymentProblem } from '@openprim/billing'

const onProblem = ({ message }: PaymentProblem) => tellStaff(message)

// Staff looked at both payments at Stripe. Call it when they press "send it back".
const sendBack = ({ providerRef, amount, currency }: PaymentProblem) =>
  payments.refund({ refundKey: `back-${providerRef}`, providerChargeId: providerRef, amount, currency })

const webhook = (request: Request) => ingestWebhook(request, { provider: payments, dedupStore, ledger, dispatch, onProblem })
```

- `dispatch` doesn't get that payment then. Without `onProblem` it is written to `console.error`, and `dispatch` gets it like any other.
- It is in your ledger under a key of its own, because you have the money until you send it back.
- `onProblem` can run twice for one payment. When it throws, the provider sends the event again.
- `confirmSettlement` takes `onProblem`, too.
- Only two payment intents of Stripe (`pi_…`) are two payments for certain. Any other pair of IDs can be one payment with two names, such
  as `pi_1` and `ch_1`. Such a payment is not booked again, and `console.error` tells you to look at both.
- `onProblem` doesn't know why you got two payments. If you use one charge key for several payments on purpose, give each its own key.
- A payment that was booked before you updated doesn't say which one it is, so a second one is not found there.

**A Stripe refund can fail weeks after it succeeded,** for example when the buyer's bank account is closed. You have the money back
then, and the buyer still waits for it. Subscribe your webhook to `refund.failed`, book it back, and pay the buyer in another way:

```ts
if (event.kind === 'refund_failed') {
  await db.transaction((tx) => confirmRefundFailed(event.refundKey, event, { ledger: dbLedger(tx) }))
}
```

## Subscriptions

`dbSubscriptions` keeps the subscriptions of your teams or users in your Postgres database, from Stripe and from PayPal alike, and tells
your app what each of them has. It connects to the plans of `@openprim/entitlements`, or to a table of your own:

```sh
npm install @openprim/billing @openprim/ledger @openprim/entitlements @openprim/db drizzle-orm stripe @electric-sql/pglite
```

```ts
import { dbLedger, ledgerSchema, pushSchema as pushLedger } from '@openprim/ledger'
import { definePlans, plansSchema, pushSchema as pushPlans } from '@openprim/entitlements/plans'
import { pglite } from '@openprim/db/pglite'
import { ingestWebhook } from '@openprim/billing'
import { stripe } from '@openprim/billing/stripe'
import { billingSchema, dbWebhookEvents, pushSchema as pushBilling } from '@openprim/billing/store-db'
import { dbSubscriptions, pushSchema, subscriptionSchema } from '@openprim/billing/subscriptions'
import { stripeSubscriptions } from '@openprim/billing/subscriptions/stripe'

const db = pglite({ ...ledgerSchema, ...billingSchema, ...plansSchema, ...subscriptionSchema })
await pushLedger(db) // these create the tables, once
await pushBilling(db)
await pushPlans(db)
await pushSchema(db)

const secretKey = process.env.STRIPE_SECRET_KEY!
const payments = stripe({ secretKey, webhookSecret: process.env.STRIPE_WEBHOOK_SECRET! })
const ledger = dbLedger(db)
const plans = definePlans({ free: { limits: { seats: 1 } }, pro: { limits: { seats: 10 } } }, { default: 'free' })

const subscriptions = dbSubscriptions(db, {
  provider: stripeSubscriptions(secretKey, { plans: { pro: process.env.STRIPE_PRICE_PRO! } }),
  ledger,
  // In the transaction that saves the subscription, once for each real change.
  onChange: (tx, { owner, plan, active, activeUntil }) => plans.setPlan(tx, owner, active ? plan : null, { until: activeUntil }),
})

// The button: send the buyer to this page of Stripe.
const subscribe = (teamId: string) => subscriptions.start({
  owner: teamId, plan: 'pro', returnUrl: 'https://app.example/plan', cancelUrl: 'https://app.example/plan',
})

// The address that you give to Stripe.
const webhook = (request: Request) => ingestWebhook(request, {
  provider: payments, dedupStore: dbWebhookEvents(db), ledger,
  dispatch: async (event) => { await subscriptions.handle(event) },
})
```

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`. With Drizzle
Kit, export `billingSubscriptions` and `billingSubscriptionOwners` from your schema file instead of calling `pushSchema`.

Subscribe your webhook at Stripe to `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
`customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`,
`customer.subscription.pending_update_applied`, `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`,
`invoice.voided`, `invoice.marked_uncollectible`, `refund.created`, `refund.updated` and `refund.failed`.

### What your app hears

`onChange` gets what the owner has now, over all their subscriptions:

| Field | What it says |
| --- | --- |
| `owner` | Whose it is: a team or a person, any text. |
| `plan` | Your name of the plan, never the provider's ID. It stays there when the plan has ended. |
| `active` | The owner may use it now. The days of grace count. |
| `paidUntil` | The end of what was paid, or of the trial. |
| `activeUntil` | The same with the days of grace. It is the `until` of `setPlan`. |
| `seats`, `status`, `endsAt` | `endsAt` is set after a cancellation. |
| `nextPlan`, `nextSeats` | What was changed at PayPal and isn't paid yet. |

- It runs once for each real change, in the transaction that saves it. When it throws, nothing of the change is saved, `handle` throws
  too, and the event comes again. The payment is in the ledger all the same.
- It also gets what the owner had before, as `{ plan, active }`: `onChange: async (tx, now, before) => { … }`. So one welcome goes out for each
  start: `if (now.active && !before.active)`. Don't send it there, but save it in `tx` for a job or an outbox. `before.plan` is null when they never had a plan.
- `subscriptions.get(owner)` gives the same for a page.
- An event only says which subscription to look at. The state comes from the provider each time, so events can come twice, late or in any
  order.
- Whoever cancels at PayPal and buys another plan has the new one at once. When that ends first, the rest of the old one comes back. At Stripe,
  the canceled one goes on until the paid time is over, and `start` throws `ALREADY_SUBSCRIBED` until then. Call `resume` and then `change`.
- A month that you give away in Stripe's dashboard, with a pause or a voided invoice, counts as paid. One that you mark there as paid counts, too,
  and isn't in your ledger, because no payment came through Stripe.
- A bank debit at Stripe takes days. The first one has to arrive before the plan begins. A later one counts as paid while it is on its way.
- A late payment changes nothing for `graceDays`, which are 3 if you don't say otherwise. Then `active` is false, and it is true again when the money comes.

### What the buyer can do

```ts
await subscriptions.start({ owner, plan: 'pro', seats: 5, trialDays: 14, email, returnUrl, cancelUrl }) // { url }
await subscriptions.refresh(owner) // on the page they come back to, so that they don't wait for the webhook

const change = await subscriptions.change({ owner, plan: 'team', seats: 8, returnUrl, cancelUrl })
if (change.kind === 'confirm') redirect(change.url) // everything stays as it is until they are done there

await subscriptions.cancel({ owner }) // they keep what is paid
await subscriptions.resume(owner) // they changed their mind
await subscriptions.cancel({ owner, now: true }) // it ends at once
await subscriptions.cardPage({ owner, returnUrl }) // where they change the card
await subscriptions.payPage(owner) // the open invoice: another card, or the confirmation for their bank. Null when nothing is open
```

- **The start is a page of the provider.** Stripe's page asks for the card, the confirmation of the bank and the tax, so your app needs no form
  and nothing in the browser. Give it more settings with `stripeSubscriptions(key, { plans, checkout: { automatic_tax: { enabled: true } } })`.
- **One subscription for each owner.** Two clicks give the same page. From the moment the buyer agrees, `start` throws
  `ALREADY_SUBSCRIBED`, also when the payment takes days. `isSubscriptionError(error, 'ALREADY_SUBSCRIBED')` recognizes it. With
  the `status` `late` or `stopped`, show them `payPage`, or cancel first.
- **`cancel` returns `{ canceled, subscription }`.** `canceled` is false when there was nothing to cancel, or it was canceled before. For an entry in
  your log, pass `alsoSave: (subscription, db) => [auditStatement(db, …)]`. It is saved together with the cancellation, or neither, and gets what
  was there until then. When the provider can't be reached, `cancel` throws, and the timer cancels it later.
- **A trial is only for the first subscription** of an owner.
- **Whoever cancels and comes back** before the paid time is over:
  - At Stripe, the old one is still there, so `start` throws `ALREADY_SUBSCRIBED`, also for another plan. Call `resume`, and for another plan
    `change` after it. When `change` gives a page to confirm, the old plan goes on, and is paid again, until the buyer is done there.
  - At PayPal, the old one has ended, and they start again. For the same plan, the first payment comes when the paid time is over, so nobody pays
    twice for the same days. Whoever goes from PayPal to Stripe has the same, but Stripe needs two days for it: when less is left, the new month
    begins at once.

The two providers differ in this:

| | Stripe | PayPal |
| --- | --- | --- |
| `change` | The buyer pays the difference now, or it is taken off the next invoices. | The buyer agrees on PayPal's page. The new price and the new plan begin with the next payment. |
| `cancel` | It ends when the paid time is over. | It ends at PayPal at once. The owner keeps the plan until then. |
| `resume` | Yes | No, PayPal can't. It throws `UnsupportedOperation`, and the buyer starts again. |
| `cardPage` | A page of Stripe. Turn on the customer portal in the dashboard first. | In their PayPal account. It throws `UnsupportedOperation`. |
| Seats | Yes | The plan needs `quantity_supported` at PayPal. |
| Plans | Any prices in the same currency | They belong to the same product at PayPal. Otherwise it refuses `change`. |

For PayPal, only the provider is another one, and `paypal` is the one that you give to `ingestWebhook`:

```ts
import { paypalSubscriptions } from '@openprim/billing/subscriptions/paypal'

const subscriptions = dbSubscriptions(db, { provider: paypalSubscriptions(paypal, { plans: { pro: 'P-…' } }), ledger, onChange })
```

Subscribe that webhook to all `BILLING.SUBSCRIPTION.*` events, `PAYMENT.SALE.COMPLETED` and `PAYMENT.SALE.REFUNDED`. An app with both providers makes one of these for
each, on the same tables, with the same `graceDays` and `onChange`.

### New prices

Put the new price first, and keep the old one: `plans: { pro: ['price_new', 'price_old'] }`. The first one is sold. People on the others
keep their plan. That is also the way for a price by the year: `start({ owner, plan: 'pro', price: 'price_year', … })`. When a
subscription has a price that isn't in the list, the owner keeps the plan they have, and `onProblem` hears of it.

### Refunds

Send the money back in the dashboard, with `payments.refund`, or with `paypal.refundSale`. The last payment is `paymentRef` in
`subscriptions.get(owner)`: it is the `providerChargeId`, and the `chargeKey`, too. The webhook books the refund in the ledger, each one once.

- When everything that was paid for the running period went back, the plan ends, also after several parts. The subscription at the
  provider ends too, so that the next payment doesn't bring the plan back.
- A part, or a refund of an earlier payment, changes nothing. Nothing ends either when a credit, or money outside Stripe, had paid a part of
  the period.
- **Do you want to give a month back, and the subscription goes on?** Send back a little less than everything, such as all but one cent, or
  give a credit at Stripe. To end it after a refund that changed nothing, call `subscriptions.cancel({ owner, now: true })`.
- **Did somebody cancel at PayPal, start the same plan again, and then get the old payment back?** The new subscription is a trial until the end
  of the time that was paid before, so the plan stays until then, although the money went back. If it should end, call
  `subscriptions.cancel({ owner, now: true })` too. That ends the new subscription at the provider as well. Whoever starts again after it pays from
  that day on. `paymentRef` is null in such a trial, so look for the old payment at PayPal.
- A dispute books nothing and changes nothing. Listen to `charge.dispute.created` at Stripe and `CUSTOMER.DISPUTE.CREATED` at PayPal, and let
  a person decide.

### The timer

Run this every hour. It ends plans that were not paid, finds what a lost webhook missed, and repeats what failed:

```ts
await subscriptions.check()
```

It asks for each subscription once a day, and more often when a payment is late or expected. One call looks at 100 of them at most. With more
than 2000 subscriptions, call it more often, or with a higher `limit`.

### What a person has to look at

`onProblem` gets a `message` for your staff. Without it, that is written to `console.error`.

| `kind` | What happened |
| --- | --- |
| `second_subscription` | The owner agreed to two, for example on an old page. The second one is ended. If it was paid, send the money back. |
| `payment_after_end` | A payment came for a subscription that is over. It is booked, and gives no plan. |
| `unknown_price` | A price is missing in `plans`. |
| `refund_failed` | The buyer didn't get a refund, and you have the money. |
| `refund_not_booked` | PayPal says that a payment went back, and its message never came. Book the refund by hand. |

### When you have a table of your own

1. Create the two tables, and set up `dbSubscriptions`. In `onChange`, write to your own table for now, so that nothing else has to change.
2. Send the webhook events to `subscriptions.handle` too, instead of your own code for subscriptions.
3. Take over what is running. You can run this again after an error:

   ```ts
   for (const old of await db.select().from(yourSubscriptions)) {
     await subscriptions.adopt({ owner: old.teamId, plan: old.plan, providerRef: old.subscriptionId }) // 'sub_…' or 'I-…'
   }
   ```

   The state comes from the provider. Payments from before that moment are not booked, because they are in your books already, and what you
   had sent back by then ends nothing. Put every price that somebody still pays into `plans` first. An owner with two running subscriptions
   throws `ALREADY_SUBSCRIBED`: decide which one stays.
4. Start new ones with `subscriptions.start`, and read with `get`, or from the plans. Then your own table can go.

## Hold now, take later

Reserve the money when the buyer orders, and take it when you ship. You take all of it or a part, once, and the rest goes back to
the buyer.

```ts
import { confirmSettlement, type ProviderEvent } from '@openprim/billing'
import type { HoldRef } from '@openprim/billing/holds'
import { stripeHolds } from '@openprim/billing/holds/stripe'

const holds = stripeHolds(stripeSecretKey)

// 1. The buyer orders. Save the result with the order, and give `clientSecret` to Stripe's form.
async function hold(orderId: string, amount: bigint, currency: string): Promise<HoldRef & { clientSecret: string }> {
  const { providerRef, clientSecret } = await holds.startHold({ chargeKey: orderId, amount, currency })
  return { chargeKey: orderId, providerRef, amount, currency, clientSecret }
}

// 2. You ship. Hand the parcel over only when this returns true. Call it again after an error: it takes the money once.
async function take(ref: HoldRef, amount: bigint): Promise<boolean> {
  const taken = await holds.captureHold(ref, amount)
  if (taken.kind !== 'captured') return false
  await confirmSettlement(ref.chargeKey, { amount: taken.amount, currency: taken.currency }, { ledger })
  return true
}

// 3. Or you don't ship. This gives everything back. Save first that the order is cancelled.
const cancel = (ref: HoldRef) => holds.releaseHold(ref)

// 4. The return page, a timer and the webhook ask what is true now. `findOrder` reads what you saved.
async function onEvent(event: ProviderEvent) {
  const providerRef = holds.holdRefOf(event)
  const order = providerRef ? await findOrder(providerRef) : null
  if (!order) return null
  return order.cancelled ? holds.releaseHold(order.ref) : holds.checkHold(order.ref)
}
```

A buyer can still approve a PayPal order that you have cancelled, and `checkHold` reserves the money then. So never call it for a
cancelled order: `releaseHold` gives the money back.

If the answer of `startHold` gets lost, call it again with the same `chargeKey`. PayPal remembers the key for six hours and Stripe for a
day. After that it starts a second hold, so call only `checkHold` once you have saved `providerRef`.

`checkHold` returns one of these:

| `kind` | What it means |
| --- | --- |
| `waiting` | The buyer has to approve it, with `clientSecret`. |
| `pending` | The provider still works on it. Ask again later. |
| `held` | The money is reserved, safely until `safeUntil`. The hold is over at `endsAt`. |
| `captured` | You have the money: `amount` in `currency`. Save it with your order, and use `captureRef` as the `providerChargeId` of a refund. |
| `released` | The buyer has the money again: you released it, the time ran out, or PayPal refused the capture. |

Stripe tells the exact end for a card, usually seven days. The capture of a hold reaches your webhook as `other`, so book what
`checkHold` says. Stripe also reports money that you didn't take as a refund. That is `other`, too, because you never had it.

For PayPal, everything stays the same but the setup:

```ts
import { paypalHolds } from '@openprim/billing/holds/paypal'

const holds = paypalHolds({ clientId, clientSecret, webhookId, merchantId })
const { providerRef, clientSecret } = await holds.startHold({ chargeKey: order.id, amount: 5000n, currency: 'EUR', paypal: { returnUrl, cancelUrl } })
```

Send the buyer to `clientSecret`. When they come back, `checkHold` reserves the money. PayPal keeps it safe for three days and ends the
hold after 29. When you ship later than three days, `captureHold` renews the hold first. If PayPal refuses that, you get `held` with
PayPal's reason in `renewalRefused`, and nothing is taken. Then release it, or try anyway:

```ts
await holds.captureHold(ref, 5000n, { withoutGuarantee: true })
```

Subscribe your PayPal webhook to `CHECKOUT.ORDER.APPROVED`, `PAYMENT.AUTHORIZATION.VOIDED` and `PAYMENT.CAPTURE.COMPLETED`.

A mistake throws before any money moves: `HoldConflictError` for another amount or currency than before, and `HoldUnavailableError` when
there's nothing to take.

## Save a payment method, charge it later

The buyer agrees once, and you charge them when it's time: for the next delivery, or for what they used this month. Card numbers go to
Stripe or PayPal and never reach your server.

```ts
import { type SavedMethod, type SaveRef, settleSavedCharge } from '@openprim/billing/saved'
import { stripeSaved } from '@openprim/billing/saved/stripe'

const saved = stripeSaved(stripeSecretKey)

// 1. The buyer wants to save a payment method. Keep the result, and give `clientSecret` to Stripe's form.
async function start(saveKey: string, customerRef?: string): Promise<SaveRef & { clientSecret: string }> {
  return { saveKey, ...await saved.startSave({ saveKey, customerRef }) }
}

// 2. The return page calls this, and a timer for buyers who closed it. Save the method with your user.
async function finish(ref: SaveRef): Promise<SavedMethod | null> {
  const saving = await saved.checkSave(ref)
  return saving.kind === 'saved' ? saving : null
}

// 3. Later, without the buyer. Call it again after an error and while it's `pending`: it takes the money once and books it once.
function pay(chargeKey: string, amount: bigint, currency: string, { customerRef, methodRef }: SavedMethod) {
  return settleSavedCharge({ chargeKey, amount, currency, customerRef, methodRef }, { saved, intentStore, ledger })
}
```

`intentStore` is the one that `settleCharge` takes, such as `dbIntents(db)`. It keeps the charge between two steps: `startCharge`
prepares it and takes nothing, and `charge` takes the money. You can call both yourself and keep `providerRef` in a table of your own.

A charge returns one of these:

| `kind` | What it means |
| --- | --- |
| `captured` | You have the money: `amount` in `currency`. Use `captureRef` as the `providerChargeId` of a refund. |
| `settled` | An earlier call of `settleSavedCharge` has booked it. |
| `pending` | The provider still works on it. A direct debit takes days. |
| `waiting` | The bank wants the buyer. Send them a link to a page with `clientSecret`. |
| `declined` | Nothing was taken, and `code` is the reason. Close it with `intentStore.markIntentFailed(chargeKey)`, and use a new `chargeKey` for the next try. A charge that you closed has the code `closed`. |

- **Ask first.** Tell the buyer what you'll charge and when, and keep their consent. Stripe and PayPal both want that.
- **The provider hears that nobody is there.** Banks decline fewer charges that way. When the buyer is on your page, use a normal
  payment.
- **After you gave a buyer `clientSecret`, don't start another charge for the same thing.** They can still pay the first one, also after
  a card was refused, so it stays `waiting`. To end it at Stripe, call `cancelCharge` of `@openprim/billing/stripe` for it.
- **Stripe's form for a `waiting` charge** offers the kind of payment method that was saved, such as a card. With Link it offers a card, too.
- **Take `customerRef` from your own user, never from the request.** Then nobody can pay with the card of somebody else.
- **`label` is all you show:** "Visa 4242", or "PayPal j\*\*\*@example.com".
- **To forget a method,** call `saved.removeMethod(method)`. Buyers can do it at PayPal, too: `saved.removedMethodOf(event)` tells which
  one is gone.
- **The timer for charges that stayed open** works here, too. For PayPal, ask `saved.checkCharge` in it: a `captured` charge is settled. Return
  the `providerRef` that you asked with, not `captureRef`, because a later run looks for the charge with it. One that is `declined`, or still `started` after a day, has failed.
- **For a webhook event,** `saved.chargeRefOf(event)` returns the `providerRef` of the charge. Call `pay` for it again. It takes nothing for a charge
  that you closed.

For PayPal, everything stays the same but the setup:

```ts
import { paypalSaved } from '@openprim/billing/saved/paypal'

const saved = paypalSaved({ clientId, clientSecret, webhookId, merchantId })
const { providerRef, customerRef, clientSecret } = await saved.startSave({ saveKey: 'user-1-first', paypal: { returnUrl, cancelUrl } })
```

Send the buyer to `clientSecret`, and call `checkSave` within three days after they come back.

PayPal has to approve your account first. Apply under Account Settings > Payment Preferences > Save PayPal and Venmo payment methods,
and turn on Vault for your app in the developer dashboard. It works in 35 countries: the United States, Canada, Australia, China, Hong
Kong, Japan, Singapore, and 28 in Europe. Until then you get a `SavingNotAllowedError`.

Subscribe your PayPal webhook to `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED` and
`VAULT.PAYMENT-TOKEN.DELETED`.

A mistake throws before any money moves: `MethodGoneError` when the customer has no such method, and `SavedConflictError` for a key that
you used with another amount or method. After a `MethodGoneError`, close the charge, and use a new `chargeKey` with another method.

## Morning

Call `morning({ apiUser, apiPass, webhookSecret, baseUrl })` from `@openprim/billing/morning`. Production uses
`https://api.greeninvoice.co.il/api/v1`; sandbox uses
`https://sandbox.d.greeninvoice.co.il/api/v1`.

Pass host URLs through `request.morning.successUrl`, `failureUrl`, and `notifyUrl`.
On `requires_redirect`, navigate the buyer to `redirectUrl`; do not mark the order paid.
Configure Morning's `payment/received` webhook to reach the host endpoint, preserving the
raw body and all `x-webhook-*` headers. Feed it through `ingestWebhook`; the authenticated
settlement webhook recovers `chargeKey` and is the only path that confirms settlement.
Morning's messages about documents, expenses and sale pages are `other`, and the same message counts once.
Pass `settlementPreflight` to `ingestWebhook` and return `'reject'` when `event.amount` or
`event.currency` differs from your order. It runs before anything is booked. Log the payment before
you return `'reject'`, because Morning won't send it again.
Morning creates the paid document automatically, so `emitsInvoiceOnCharge` is `true`.

Morning has no documented refund API. Catch `isUnsupportedOperation(error)` and show a
refund-unavailable/manual-support state; never report a successful reversal.

## Read, cancel and pay back a Stripe payment

`stripe` from `@openprim/billing/stripe` has a call for each, so you need no Stripe client of your own. Save `providerRef` from `charge`
with your order:

```ts
import { stripe } from '@openprim/billing/stripe'

const payments = stripe({ secretKey, webhookSecret })
const ref = { chargeKey: order.id, providerRef: order.paymentId, amount: order.total, currency: order.currency }

const now = await payments.readCharge(ref)     // the return page, or to show the form again
const end = await payments.cancelCharge(ref)   // nobody can pay it any more, if `end.kind` is 'cancelled'
await payments.refund({ refundKey: 'return-7', providerChargeId: order.paymentId, amount: 500n, currency: order.currency })
```

`readCharge` and `cancelCharge` say how the payment is:

| `kind` | What it means |
| --- | --- |
| `requires_client_action` | The buyer has to pay, or to try again. Give `clientSecret` to Stripe's form. |
| `pending` | The buyer is done and the money comes later, as with a bank debit or a voucher. It's not cancelled. |
| `settled` | You have the money. Pass the result to `confirmSettlement`. `refunds` has what went back. |
| `refunded` | The buyer paid and got all of it back. |
| `cancelled` | No money comes any more. |

- **Close an order only on `cancelled`.** The buyer can be faster than you, and then it's `settled`. After an error you know nothing: try again.
- `refund` looks for a refund with the same `refundKey` first, so a second try pays nothing twice, even days later. It takes a seller's
  share back when the payment gave them one.
- Another amount, currency or charge than the payment has is an error.

### Observe an original Stripe payment without creating one

`readOriginalStripeCharge(stripeClient, {chargeKey, providerRef, amountMinor, currency, livemode})`
on `/stripe` retrieves the original known PaymentIntent, or performs one bounded exact-key
search and then retrieves the unique candidate. All tuple inputs must come from the host's
original server-owned payment source. It returns `not_observed` or validated provider facts;
missing or ambiguous observations never authorize another create. API failures are typed
redacted errors. The operation invokes no Stripe mutation.

`createdAt` is the provider object's creation timestamp, not payment settlement time. The
host must use its separately verified settlement evidence. `clientSecret` appears only for
actionable original intents; handle it as sensitive buyer-only confirmation data, never log
it, put it in a URL or save it in public evidence. Offline SDK tests do not establish live
provider readiness or configured sandbox acceptance.

### Stripe platform-charge refund routing

For a platform PaymentIntent with separately reviewed beneficiary payouts, construct the
existing Stripe adapter with `refundRouting: 'platform'`. Refund submission omits Connect
transfer and application-fee reversal flags. Omission or `'legacy-connect'` preserves the
legacy request exactly. The captured configuration cannot be changed by a refund body or
later object mutation. Platform mode rejects a charge-time Connect extension and a Connect
authorizer configuration before any provider call. It never routes beneficiary payouts.

The existing immediate refund result retains its provider-event identity. Modern reviewed
refunds reconcile using their original `refundKey` against `platformRefundKey` metadata and
the exact original amount/currency/PaymentIntent; a lookup never resubmits the refund.
