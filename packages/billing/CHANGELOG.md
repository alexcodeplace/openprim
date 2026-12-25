# @openprim/billing

## 0.7.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/ledger@0.3.2
  - @openprim/util@0.8.2

## 0.7.1

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.
- Updated dependencies [b75524c]
  - @openprim/util@0.8.1
  - @openprim/ledger@0.3.1

## 0.7.0

### Minor Changes

- 6c5cf7a: Subscriptions through Stripe, and one store for the ones of Stripe and PayPal:
  
  ```ts
  const subscriptions = dbSubscriptions(db, {
    provider: stripeSubscriptions(secretKey, { plans: { pro: 'price_…' } }), // or paypalSubscriptions(paypal, { plans: { pro: 'P-…' } })
    ledger,
    onChange: (tx, { owner, plan, active, activeUntil }) => plans.setPlan(tx, owner, active ? plan : null, { until: activeUntil }),
  })
  const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', returnUrl, cancelUrl })
  ```
  
  - The buyer can start with a trial and a number of seats, change the plan, cancel and take that back, change the card, and pay an open invoice.
  - One subscription for each owner, also with two clicks at once. `onChange` runs once for each real change, in the transaction that saves it, and also gets what the owner had before.
  - `cancel` says whether it canceled anything, and `alsoSave` saves an entry in your log together with it.
  - Webhook events can come twice, late and in any order: the state always comes from the provider. `subscriptions.check()` in a timer finds what a lost one missed.
  - A late payment has days of grace. A refund of everything that was paid for the period ends the plan and the subscription, and a part changes nothing. Each payment and refund is booked in your ledger once.
  - `subscriptions.adopt` takes over a subscription that your app started itself. The README says how to move from a table of your own.
  
  It is in `@openprim/billing/subscriptions`, with `/stripe` and `/paypal` next to it, and has two tables of its own: `billing_subscriptions` and `billing_subscription_owners`. If you don't use it, you need no migration.
  
  `paypal.createSubscription` takes `quantity` and `startAt` now, `paypal.reviseSubscription` takes `quantity`, and `paypal.getSubscription` also says how often the plan is paid, in `cycles`.

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/ledger@0.3.1

## 0.6.2

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/ledger@0.3.1

## 0.6.1

### Patch Changes

- d57d0ee: `paypal` refuses `sandbox: true` at once when `apiBaseUrl` is the address of PayPal's live site. Leave one of the two out. Every other `apiBaseUrl` goes with `sandbox` as before.
- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- c144438: Refunds in currencies without decimals. **Update both packages together.** `ledger` is an optional peer of `billing` now, so your package manager tells you when yours is too old. It doesn't install it for you.
  
  - **ISK and UGX with Stripe.** When Stripe reports a refund again that version 0.5.0 or earlier had booked, it is found, and not booked a second time. Those versions booked a hundred times the amount, as Stripe counts these two. The old entry stays as it is, so correct it with one of your own if you have not done that yet.
  - **`paypal.refundSale`** refunds a payment of a subscription in every currency that a subscription can have, such as JPY, HUF, TWD and CHF. Before, it knew six of them.
  
  In `@openprim/ledger`, `sameAs` of `appendEntry` takes `otherDeltas`: other amounts that the entry may be saved with.
- c144438: `stripeSaved` charges saved payment methods also when you set `apiVersion`, or your own Stripe client, to version `2026-09-30.endive` or later. Stripe refused such a charge with `payment_method_types_no_longer_supported`, and took nothing. With the version that this package uses by itself, nothing changes.
- Updated dependencies [338591b]
- Updated dependencies [69bc953]
- Updated dependencies [c144438]
- Updated dependencies [9680577]
  - @openprim/util@0.6.1
  - @openprim/ledger@0.3.1

## 0.6.0

### Minor Changes

- 6728ee3: Payments have their amounts as bigint, like every other package: `5000n` is 50.00 EUR. So nothing has to be converted between an order and its payment any more. What is saved doesn't change, and no table does.
  
  **`JSON.stringify(event)` throws now, because JSON has no bigint.** TypeScript doesn't show it. If you put a payment event, a result or a payment problem into a job, a queue or a log, write `event.amount.toString()` there, and read it with `BigInt()`. The errors with an amount in `context` are the same.
  
  ## Calls
  
  | Before | After |
  | --- | --- |
  | `provider.charge({ chargeKey, amount: 5000, currency })`, and the same in `settleCharge` | `amount: 5000n`. From an order: `amount: order.total`, without `Number()` |
  | `stripe: { connectDestination, applicationFeeAmount: 500 }` in `charge` | `applicationFeeAmount: 500n` |
  | `provider.refund({ refundKey, chargeKey, refundId, amount: 500 })`, and the same in `refundCharge` | `{ …, amount: 500n, currency: 'EUR' }`. `currency` is new and required, and has to be the one of the payment |
  | `payments.refund({ refundKey, providerChargeId, amount: 500 })` of Stripe | `{ …, amount: 500n, currency: 'EUR' }` |
  | `payments.readCharge` and `cancelCharge` of Stripe with `amount: 5000` | `amount: 5000n` |
  | `paypal.captureOrder` and `readCapture` with `amount: 5000` | `amount: 5000n` |
  | `confirmSettlement(chargeKey, { amount: 5000, … }, bag)` | `amount: 5000n` |
  | `confirmRefund` and `confirmRefundFailed(refundKey, { amount: 500, … }, bag)` | `amount: 500n` |
  | `resolveChargeOutcome` answers `{ settled, providerRef, amount: 5000, currency }`, in `reconcileCharge` and `reconcileOpenCharges` | `amount: 5000n` |
  | `settleCheckout(deps, orderId, providerRef, 5000)` | `settleCheckout(deps, orderId, providerRef, 5000n)` |
  | `toMinorUnits(5000)` of `@openprim/billing` | removed. `BigInt(5000)` does the same |
  
  An amount that is no bigint is an error, before anything is saved or sent.
  
  ## What you get
  
  | Before | After |
  | --- | --- |
  | `event.amount` of every webhook event is `5000` | `5000n`. `BigInt(event.amount)` still works, and `event.amount === 5000` is never true |
  | `event.amountMinor` of a settlement from PayPal subscriptions | removed: `event.amount` |
  | `amount` in the results of `charge`, `refund`, `readCharge`, `cancelCharge`, `captureOrder` and `readCapture` | bigint, also in `refundedAmount` and `refunds[].amount` |
  | `paypalEventRefund(event)?.amount` | bigint |
  | `onLatePayment({ order, providerRef, amount, currency })` and `onProblem({ kind, amount, … })` | `amount` is a bigint |
  | `dispatch.request.amount` of `claimPurchaseCharge` in `@openprim/commerce-marketplace/purchase` | bigint |
  | `error.context.amount` of `ChargeConflictError` and `RefundExceedsPaidError` | bigint |
  | `error.context.value` of `InvalidAmountError` | a text, such as `'-1'` |
  
  ## What you write yourself
  
  | Before | After |
  | --- | --- |
  | a `refund` function for `executeRefund` and `reconcileStuckRefunds` gets `{ refundKey, chargeKey, refundId, amount: 500 }` | it gets `amount: 500n` and also `currency`. It answers with `amount: 500n` |
  | an `IntentStore` of your own gets `claimIntent(chargeKey, { amount: 5000, currency })` | it gets `amount: 5000n`, and gives a bigint back from `claimIntent` and `listUnsettledIntents`. A column with BIGINT stays: with Drizzle, declare it as `bigint('amount', { mode: 'bigint' })` |
  | a `PaymentProvider` or `onePerCart` of your own | gets and gives every amount as bigint. A provider can have `checkAmount(amount, currency)`, which throws for an amount that it can never take |
  | `plainAmount(amount, 'a hold')` and `money(amount, currency)` of `@openprim/billing/holds` | gone. `holdProvider` checks the amount before it calls you, and `Number(amount)` makes a plain number for your provider |
  | `chargeIntents` of `@openprim/billing/store-db`: `row.amount` is `5000` | `5000n`. The column is the same |
  
  `HoldRequest` and `SavedChargeRequest` had bigint already. Holds and saved payment methods don't change.
  
  Orders above 90 trillion in the smallest unit were refused before. Now only the providers have a limit.
- 48fe670: `settleCharge` and `settleSavedCharge` always compare a repeated charge with what was paid under its `chargeKey`. So an intent store has one way to say that a charge is settled: with its row. `dbIntents` does that, and nothing changes for you if you use it.
  
  | Before | After |
  | --- | --- |
  | `claimIntent` of an `IntentStore` of your own can return `'settled'` for a paid charge | it returns `{ status: 'settled', amount: 5000n, currency: 'EUR', providerRef: 'pi_1' }` from the row. `providerRef` can be null. `'settled'` alone is a `TypeError`, and nothing is charged |
  | `settleSavedCharge` returns `{ kind: 'settled' }` for a charge that such a store calls settled | the same for the same amount and currency. For another one it throws `SavedConflictError` |
  
  What your table has stays as it is. An older store has the amount and the currency in it already, because `claimIntent` gets both.
- 9c83f9d: The database is given once. `dbLedger(db)` of `@openprim/ledger` is a ledger that knows its database, and every call that books a payment or a refund takes that one value. The checkout doesn't ask for a ledger at all any more: it books in its own `db`. **Update the four packages together.** Entries and keys stay as they are.
  
  | Before | After |
  | --- | --- |
  | `import { appendEntry } from '@openprim/ledger'`, `const ledger = { appendEntry }` | `import { dbLedger } from '@openprim/ledger'`, `const ledger = dbLedger(db)` |
  | `confirmSettlement(chargeKey, payment, { ledger, db })` | `confirmSettlement(chargeKey, payment, { ledger })` |
  | `confirmRefund(refundKey, refund, { ledger, db: tx })` in a transaction, and `confirmRefundFailed` | `confirmRefund(refundKey, refund, { ledger: dbLedger(tx) })` |
  | `settleCharge(request, { provider, ledger, db, intentStore })` | `settleCharge(request, { provider, ledger, intentStore })` |
  | `refundCharge(request, { provider, ledger, db })` | `refundCharge(request, { provider, ledger })` |
  | `reconcileCharge(chargeKey, { …, ledger, db })` | `reconcileCharge(chargeKey, { …, ledger })` |
  | `settleSavedCharge(request, { saved, intentStore, ledger, db })` of `@openprim/billing/saved` | `settleSavedCharge(request, { saved, intentStore, ledger })` |
  | `ingestWebhook(request, { provider, dedupStore, dispatch, ledger, db })` | `ingestWebhook(request, { provider, dedupStore, dispatch, ledger })` |
  | `reconcileOpenCharges({ db, ledger, … })` of `@openprim/billing/store-db`, with `{ appendEntry }` | the same, with `dbLedger(db)` |
  | `CheckoutDeps` of `@openprim/commerce-checkout`: `{ provider, ledger, db, … }` | `{ provider, db, … }` |
  | a ledger of your own: `{ appendEntry: (db, entry) => … }` | `{ append: (entry) => … }`. Hand over every field of `entry` |
  | `LedgerOutdatedError`, `isLedgerOutdatedError` of `@openprim/billing` | gone. `dbLedger(db)` always sees whether a payment or a refund is booked already |
  | types `LedgerSeam`, `LedgerDbBag` of `@openprim/billing` | `Ledger` of `@openprim/ledger`, `LedgerDeps` of `@openprim/billing` |
  | types `SettleChargeDeps<S>`, `ReconcileChargeDeps<S>`, `RefundChargeDeps<S>`, `IngestWebhookDeps<S>`, `SettleSavedChargeDeps<S>` | the same without `<S>` |
  
  **Take care with a transaction:** `dbLedger(db)` inside `db.transaction` books outside of it, also when the rest is undone. Write `dbLedger(tx)` there. TypeScript doesn't see the difference, as it didn't before.
  
  `@openprim/commerce-checkout` needs the tables of the ledger in the same database: `pushSchema` of `@openprim/ledger`. If you passed `{ appendEntry }`, you have them. It brings `@openprim/ledger` with it now.
- 20fa67f: The signature of a Morning webhook covers its body, so the body says what an event is about and names it.
  
  | Before | After |
  | --- | --- |
  | `event.eventId` of an event with the kind `other` is `delivery:` and the ID of the delivery | `body:` and a hash of the body. The same message counts once, whatever its delivery is called |
  | a message without the header `x-webhook-delivery-id` is refused | it is read like any other |
  | a message with the topic `payment/received` is a payment | the same, unless its body is about a document, an expense or a sale page. Then it is `other` |
  
  Payments keep their `eventId`, such as `payment:6f708192`, so none is booked twice. An `other` event from before the update that Morning sends again after it reaches your `dispatch` once more.
- 3286b35: One way to pay partners, and it works with Stripe: `requestReviewedPayout`, `sendReviewedPayout` and `reconcileReviewedPayout` from `@openprim/affiliate/payouts`. A person approves each payout, and nothing is sent twice when an answer gets lost. `stripe(…)` and `paypal` both know how to send.
  
  **Before you send payouts with this version, stop the servers of the earlier one and run `adoptOldPayouts(db, { currency })` once.** It gives the payouts that are still open their place here. The README says what to do with each group that it returns. Payouts that have ended stay as they are, and no table changes.
  
  | Before | After |
  |---|---|
  | `settlePayout(db, executor, { payoutId })` | `sendReviewedPayout(db, stripe({ … }), { payoutId, approval: { kind: 'manual', actorId } })` from `@openprim/affiliate/payouts` |
  | your own `PayoutExecutor` with `transfers.create` | `stripe({ secretKey, webhookSecret })` from `@openprim/billing/stripe` |
  | a row in `affiliatePayoutsTable` that you insert, and `debitPayoutInTx(tx, userId, payoutId, amountMinor)` | `requestReviewedPayout(db, { payoutId, provider, currency, amountMinor, minimumMinor, recipient, funding })`, or `requestReviewedPayoutInTransaction(tx, …)` |
  | status `approved`, set by your app | gone. Sending is what approves a payout |
  | `sweepStuckPayouts(db, minutes, executor)` | `reconcileReviewedPayout(db, provider, { payoutId })` for each payout that has not ended |
  | `resolveStuckPayout(db, { payoutId, outcome: { status: 'paid', externalRefs } })` | `reconcileReviewedPayout(db, provider, { payoutId, providerRef })` |
  | `resolveStuckPayout(db, { payoutId, outcome: { status: 'not_sent', reason } })` | `releaseUnsentPayout(db, { payoutId })` |
  | `cancelPayout(db, { payoutId })` returns true or false | `cancelReviewedPayout(db, { payoutId, funding })` returns the payout, and throws `PAYOUT_ALREADY_SENT` when it is under way |
  | `debitPayoutInTx`, `restorePayoutDebitInTx`, `verifyPayoutReadyForSettlement`, `ensurePayoutLedgerDebit` from `@openprim/affiliate` | gone. The calls above do it |
  | types `PayoutExecutor`, `PayoutDestination`, `SettlePayoutInput`, `SettlePayoutResult`, `StuckPayoutSweep` | gone. `PayoutProvider` from `@openprim/billing/payouts` |
  | the columns `stripe_transfer_id` and `stripe_payout_id` of `affiliate_payouts` | `provider_ref` of `affiliate_payout_transfers`. The old ones stay for old payouts |
  
  - **Stripe pays out to the partner's bank by the schedule of their account.** If your executor called `payouts.create`, and you set the accounts to manual payouts, set them back to daily.
  - **New for your own providers:** `PayoutProvider` can have `findPayout(request)`, which looks up a payout whose answer was lost.
- 7e1abe8: A PayPal refund says which charge it is for, and PayPal has to agree. PayPal keeps the `chargeKey` with every payment that `charge`, a hold or a saved payment method of this package made.
  
  | Before | After |
  | --- | --- |
  | `paypal.refund({ refundKey, chargeKey, refundId: captureId, amount, currency })` | `paypal.refund({ refundKey, chargeKey, refundId, providerChargeId: captureId, amount, currency })`. Without `providerChargeId` it is an `InvalidRequestError` |
  | `paypal.refund` for a payment that PayPal has no charge key for | add `madeElsewhere: true` |
  | `paypal.refund` for a payment that has other names at PayPal, such as one from another system | pass the capture's ID as `chargeKey`, too: `{ chargeKey: captureId, providerChargeId: captureId, … }` |
  
  - **Nothing changes** for `paypalCheckout`, and for `executeRefund` with `(request) => paypal.refund({ ...request, providerChargeId: request.chargeKey })`: both name the payment itself.
  - A refund that is refused this way sends nothing. `error.context.field` says what is missing.
  - New type `PaypalRefundRequest` in `@openprim/billing/paypal`.
- a738d00: One set of calls for PayPal subscriptions, with short names. `createSubscription` and `getSubscription` return the subscription itself, with `approvalUrl` in it as long as the buyer has to agree.
  
  | Before | After |
  |---|---|
  | `paypal.createSubscriptionCheckout(input)` returns `{ snapshot, approvalUrl }` | `paypal.createSubscription(input)` returns `{ id, state, planId, …, approvalUrl }` |
  | `paypal.getSubscriptionCheckout(id)` returns `{ snapshot, approvalUrl }` | `paypal.getSubscription(id)` returns `{ id, state, planId, …, approvalUrl }` |
  | `paypal.getSubscriptionSnapshot(id)` | `paypal.getSubscription(id)` |
  | `paypal.changeSubscriptionState({ subscriptionId, action: 'cancel', reason, idempotencyKey })` | `paypal.cancelSubscription({ subscriptionId, reason, idempotencyKey })`, and the same with `suspendSubscription` and `activateSubscription` |
  | the older `paypal.createSubscription({ idempotencyKey, planId, currentPeriod })`, without a page to agree on | `paypal.createSubscription({ idempotencyKey, planId, customId, returnUrl, cancelUrl })` |
  | the older `paypal.getSubscription(id)` with `status` and `currentPeriod` | `paypal.getSubscription(id)` with `state`, `startAt`, `lastPayment` and `nextBillingAt` |
  | the older `paypal.cancelSubscription(id)` | `paypal.cancelSubscription({ subscriptionId, reason, idempotencyKey })` |
  | `ingestWebhook`, `buildChargeKey`, `SubscriptionProvider`, `SubscriptionWebhookProvider`, `IngestWebhookDeps`, `CreateSubscriptionInput`, `ParsedSubscriptionWebhook`, `Subscription`, and what they threw, from `@openprim/billing/subscriptions` | gone. `ingestWebhook(request, { provider, dedupStore, dispatch, ledger })` from `@openprim/billing` books the payments of PayPal subscriptions |
  | a `SubscriptionWebhookProvider` of your own, with `ingestWebhook({ provider, ledger, db }, rawEvent)` | `confirmSettlement(paymentId, { amount, currency, providerRef: paymentId, subscriptionId, period, paidAt }, { ledger })` from `@openprim/billing`. `paymentId` is your provider's ID for the payment, and `period` is the one you had |
  | `paypal.reconcileSaleRefund(request)` | `paypal.refundSale(request)`, once for each refund |
  | `paypal.parseWebhook(headers, raw)` | `paypal.parseWebhook(raw, headers)` |
  | types `PaypalSubscriptionSnapshot`, `PaypalSubscriptionCheckout`, `PaypalSubscriptionCheckoutInput`, `PaypalSubscriptionRecord` of `@openprim/billing/paypal` | `PaypalSubscription` and `PaypalSubscriptionInput` |
  
  **Do you have a `settlementPreflight`? Find the subscription by `event.subscriptionId` there.** `event.chargeKey` is PayPal's ID for the payment, as it is in `dispatch`. Before, it was the subscription and the month, and only there. If your check still looks for that, it turns the payment away.
  
  Payments that earlier versions booked are found as before, and none is booked twice.
  
  `createSubscription`, `reviseSubscription`, `getSubscription` and `listSubscriptionTransactions` know JPY, HUF and TWD, too. PayPal takes them without decimals, so `120000n` is 1200 HUF. `refundSale` takes USD, EUR, GBP, ILS, AUD and CAD, as before. Refund a payment in another currency at PayPal, and the webhook reports it.
- c1b2ec1: A bank can send a refund back weeks after it succeeded. A purchase from several sellers takes that now, too: the refund is `failed`, its items can be refunded again, and the ledger adds up to zero.
  
  | Before | After |
  | --- | --- |
  | `recordPurchaseRefundOutcome` of `@openprim/commerce-marketplace/purchase` and `recordOrderRefundOutcome` of `@openprim/commerce-orders/finance` refuse a `definite_failure` for a refund that is `executed` | they take it with the provider's ID of that refund: `{ kind: 'definite_failure', provider: 'stripe', code: 'SENT_BACK', providerRef: event.providerRef }`. Without the ID, or with another one, it is refused as before |
  | a `refunded` outcome for a refund that failed is refused | the same, but when it has the ID of the refund that failed, it changes nothing and returns that refund |
  | `confirmRefundFailed(refundKey, refund, { ledger })` books the money back once for each `refundKey` | once for each refund, also when your webhook and your purchase book it under different keys. Pass the whole event |
  | `reconcileMarketplaceEarnings` and `reconcilePurchasePrograms` refuse an order with less refunded than before | what was taken back from sellers and partners stays taken back until the buyer got the money. The new refund takes nothing a second time |
  
  **What you have to do:** handle `refund_failed` in your webhook. The README of `@openprim/commerce-marketplace` has the lines. No table changes.
  
  When a part of the purchase was paid with credit, the outcome is refused with `ORDER_FINANCE_CONFLICT`, and the refund stays `executed`. Pay the buyer the part in money.
- d46a863: `@openprim/billing` and `@openprim/commerce-marketplace` use the new names in `@openprim/db` and `@openprim/util`. **Update `@openprim/db` and `@openprim/util` together with them.** Hashes that are saved, such as those of pickup proofs and of long webhook claims, stay valid.
  
  While servers of the earlier version still run, `applyVendor` doesn't wait for an application of the same user on one of them. Nobody becomes a seller twice, because the table allows one for each user: the second call fails, and can be repeated.
- 6728ee3: Amounts in Icelandic króna (ISK) and Ugandan shillings (UGX) are what they say, also with Stripe. Both have no decimals, but Stripe counts them with two: for 5000 ISK it wants the number 500000. The Stripe calls convert this in both directions, so `5000n` is 5000 ISK everywhere, in your orders and in your ledger, too.
  
  **Do you sell in ISK or UGX with Stripe? Then do this before you update:**
  
  - **If your app multiplies these amounts by 100 for Stripe itself, remove that.** Otherwise your buyers are asked for a hundred times the price.
  - If it doesn't, your buyers paid a hundredth of the price until now: Stripe took 50 ISK for 5000 ISK. Compare your orders in these currencies with the payments in Stripe's dashboard.
  
  | Before | After |
  | --- | --- |
  | `charge({ amount: 500000, currency: 'ISK' })` for 5000 ISK | `charge({ amount: 5000n, currency: 'ISK' })` |
  | the same factor in `applicationFeeAmount`, `refund`, `startHold`, `captureHold`, `startCharge` and `submitPayout` | the plain amount |
  | `event.amount / 100` in a webhook, and with `readCharge` | `event.amount` |
  | `startCheckout` of `@openprim/commerce-checkout` with a total that the provider can never take, such as 5001 in KWD: there is an order, and you get `PaymentFailedError` | there is no order, and you get `InvalidAmountError` from Stripe or `PaypalPayloadError` from PayPal |
  
  **Payments in ISK and UGX that were started before the update:**
  
  - A payment that the buyer finishes after the update is reported with what Stripe really took. If that is a hundredth of the price, the order isn't marked as paid: `readCharge` with the amount of the order throws `ChargeConflictError`, a `settlementPreflight` like the one in the README of `@openprim/commerce-checkout` turns it away and names it in your log, and without one the webhook answers with an error. Ask for the rest, or send the money back.
  - An order that was marked as paid before the update can have paid only a hundredth. Then refund it in Stripe's dashboard, because a refund of the full price is more than Stripe has.
  - A charge, hold or refund that was sent before the update and is sent again after it has another amount. Stripe refuses it with an idempotency error and takes nothing. Use a new key once you know at Stripe that the first one is over.
  - `checkHold`, `captureHold`, `releaseHold`, and `checkCharge` and `charge` of a saved payment method compare your amount with Stripe's. For one that was started before the update, pass what Stripe has: `50n` where you asked for 5000 ISK. Otherwise you get `HoldConflictError` or `SavedConflictError`, which says the amount. To end such a payment with `cancelCharge`, leave `amount` out.
  - Ledger entries stay as they are. Correct the ones that are wrong with an entry of your own.
  
  **BHD, JOD, KWD, OMR and TND** have three decimals, and Stripe takes only amounts whose last digit is 0. Another amount is an `InvalidAmountError` before anything is sent, and before the checkout makes an order. Round your prices, taxes included, to 10 of the smallest unit.
  
  **PayPal** takes HUF and TWD only without decimals, and has no ISK, UGX or KWD. The checkout refuses such a total before it makes an order, too, and such a refund before it saves one. `checkAmount(amount, currency)` of a provider tells you the same for orders that you make yourself.
- 468f53e: Shorter names, and one word for one thing. What you get from a provider or a database has its name: `resend(key)`, `paypal(options)`, `nodePg(url, schema)`. One secret is an argument of its own, with the options behind it. A store in your database starts with `db`, and stand-ins for tests say what they are.
  
  `resend`, `ses`, `postmark`, `brevo` and `sendgrid` check the message themselves and take `retry`, so `createMail` is only for a provider of your own. `nodePg` takes an address and opens the pool for you, and `db.close()` ends it. `sandbox: true` in `paypal`, `paypalHolds` and `paypalSaved` talks to PayPal's test site.
  
  The functions for email, `anthropic`, `openaiCompat`, `paypal`, `paypalHolds` and `paypalSaved` refuse a key that is missing, empty or not text when you call them, and not only at the first request. `openaiCompat('', { baseUrl })` is for a server of your own that needs no key.
  
  | Before | After |
  |---|---|
  | `makeAnthropicAdapter({ apiKey: key, ...more })` from `@openprim/ai/anthropic` | `anthropic(key, { ...more })` |
  | `makeGoogleAdapter({ apiKey: key, ...more })` from `@openprim/ai/google` | `google(key, { ...more })` |
  | `makeOpenAiCompatAdapter({ apiKey: key, ...more })` from `@openprim/ai/openai-compat` | `openaiCompat(key, { ...more })` |
  | `makeVercelEvaluationAdapter` from `@openprim/ai/vercel-evaluation` | `vercelEvaluation` |
  | `makeSystemOneEvaluationAdapter` from `@openprim/ai/systemone-evaluation` | `systemOneEvaluation` |
  | `makeMockAdapter` from `@openprim/ai/mock` | `createMock` |
  | `makeMockEvaluationAdapter` from `@openprim/ai/mock` | `createMockEvaluation` |
  | `AnthropicCreds` from `@openprim/ai/anthropic` | `AnthropicOptions` |
  | `GoogleCreds` from `@openprim/ai/google` | `GoogleOptions` |
  | `OpenAiCompatCreds` from `@openprim/ai/openai-compat` | `OpenAiCompatOptions` |
  | `new PaypalProvider(options)` from `@openprim/billing/paypal` | `paypal(options)` |
  | `createCache(createKvBackend(kv))` from `@openprim/cache/kv` | `kvCache(kv)` |
  | `createCache(createRedisBackend(redis))` from `@openprim/cache/redis` | `redisCache(redis)` |
  | `createRedisBackend(redis)` and `createRedisRefreshLock(redis)` from `@openprim/cache/redis`, each by itself | `sharedRedis(redis).backend` and `sharedRedis(redis).lock` |
  | `createKvBackend(kv)` from `@openprim/cache/kv`, by itself | gone. `kvCache(kv)` is the whole cache |
  | `createDurableObjectSnapshotStore` from `@openprim/cache/snapshot/durable-object` | `durableObjectSnapshots` |
  | `makeSettlementDispatch` from `@openprim/commerce-checkout/webhook` | `createSettlementDispatch` |
  | `createDbSettingsStore` from `@openprim/content/settings` | `dbSettings` |
  | `createContentSearchProvider` from `@openprim/content` | `createContentSearch` |
  | `createNodePgClient({ pool: new pg.Pool({ connectionString: url }), schema, ...more })` from `@openprim/db/postgres/node-pg` | `nodePg(url, schema, { ...more })` from `@openprim/db/node-pg` |
  | `createNodePgClient({ pool: new Pool({ connectionString: url }), schema, ...more })` | `nodePg(url, schema, { ...more })` |
  | `createNodePgClient({ pool, schema, ...more })` | `nodePg(pool, schema, { ...more })` |
  | `createPostgresJsClient({ connectionString: url, schema, ...more })` from `@openprim/db/postgres-js` | `postgresJs(url, schema, { ...more })` |
  | `createPostgresJsClient({ connectionString: url, ...more })` | `postgresJs(url, undefined, { ...more })` |
  | `createNeonServerlessClient({ connectionString: url, schema, ...more })` from `@openprim/db/neon-serverless` | `neonServerless(url, schema, { ...more })` |
  | `createNeonServerlessClient({ connectionString: url, ...more })` | `neonServerless(url, undefined, { ...more })` |
  | `createPgliteClient({ schema, ...more })` from `@openprim/db/pglite` | `pglite(schema, { ...more })` |
  | `createPgliteClient()` | `pglite()` |
  | `createPgliteClient({ ...more })` | `pglite(undefined, { ...more })` |
  | `createD1Client(binding, { schema, ...more })` from `@openprim/db/sqlite/d1` | `d1(binding, schema, { ...more })` from `@openprim/db/d1` |
  | `createD1Client(binding)` | `d1(binding)` |
  | `createD1Client(binding, { ...more })` | `d1(binding, undefined, { ...more })` |
  | `D1ClientOptions` from `@openprim/db/sqlite/d1` | `D1Options` from `@openprim/db/d1` |
  | `createDbSubmissionStore` from `@openprim/forms/store` | `dbSubmissions` |
  | `new MorningProvider(options)` from `@openprim/invoicing/morning` | `morning(options)` |
  | `new MorningProvider()` | `morning()` |
  | `new MockInvoiceProvider(issue)` from `@openprim/invoicing` | `createMockInvoicing(issue)` |
  | `new MockInvoiceProvider()` | `createMockInvoicing()` |
  | `createMorningClient` from `@openprim/invoicing/morning` | `morningClient` |
  | `createMorningIssuerVerifier` from `@openprim/invoicing/morning` | `morningVerifier` |
  | `createMorningDocumentReader` from `@openprim/invoicing/morning/read` | `morningReader` |
  | `pushInvoiceIssuersSchema` from `@openprim/invoicing/issuers` | `pushSchema` |
  | `pushInvoiceDocumentsSchema` from `@openprim/invoicing/documents` | `pushSchema` |
  | `makeResendAdapter({ apiKey: key, ...more })` from `@openprim/mail/resend` | `resend(key, { ...more })` |
  | `makePostmarkAdapter({ serverToken, ...more })` from `@openprim/mail/postmark` | `postmark(serverToken, { ...more })` |
  | `makeSendGridAdapter({ apiKey: key, ...more })` from `@openprim/mail/sendgrid` | `sendgrid(key, { ...more })` |
  | `makeBrevoAdapter({ apiKey: key, ...more })` from `@openprim/mail/brevo` | `brevo(key, { ...more })` |
  | `makeSesAdapter` from `@openprim/mail/ses` | `ses` |
  | `createMail(makeResendAdapter({ apiKey: key, ...more }))` from `@openprim/mail` | `resend(key, { ...more })` |
  | `createMail(makePostmarkAdapter({ serverToken, ...more }))` | `postmark(serverToken, { ...more })` |
  | `createMail(makeSendGridAdapter({ apiKey: key, ...more }))` | `sendgrid(key, { ...more })` |
  | `createMail(makeBrevoAdapter({ apiKey: key, ...more }))` | `brevo(key, { ...more })` |
  | `createMail(makeSesAdapter(options))` | `ses(options)` |
  | `createMail(makeResendAdapter({ apiKey: key }), { retry })`, and the same with the other providers | `resend(key, { retry })` |
  | `makeCaptureAdapter({ store, ...more })` from `@openprim/mail/capture` | `createMailCapture(store, { ...more })` |
  | `makeFakeMailAdapter` from `@openprim/mail/testing` | `createFakeMail` |
  | `makeResendScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `resendScheduler(key, { ...more })` |
  | `makeBrevoScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `brevoScheduler(key, { ...more })` |
  | `makeSendGridScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `sendgridScheduler(key, { ...more })` |
  | `makeResendBatch({ apiKey: key, ...more })` from `@openprim/mail/batch/resend` | `resendBatch(key, { ...more })` |
  | `makePostmarkBatch({ serverToken, ...more })` from `@openprim/mail/batch/postmark` | `postmarkBatch(serverToken, { ...more })` |
  | `ResendAdapterConfig` from `@openprim/mail/resend` | `ResendOptions` |
  | `PostmarkAdapterConfig` from `@openprim/mail/postmark` | `PostmarkOptions` |
  | `SendGridAdapterConfig` from `@openprim/mail/sendgrid` | `SendGridOptions` |
  | `BrevoAdapterConfig` from `@openprim/mail/brevo` | `BrevoOptions` |
  | `SesAdapterConfig` from `@openprim/mail/ses` | `SesOptions` |
  | `makeBrevoAdapter` from `@openprim/marketing/brevo` | `brevo` |
  | `makeSelfManagedAdapter` from `@openprim/marketing/self-managed` | `createSelfManaged` |
  | `createDbNotificationStore` from `@openprim/notifications/inbox` | `dbInbox` |
  | `createInboxChannel(createDbNotificationStore(options))` from `@openprim/notifications/inbox` | `dbInbox(options)` |
  | `createInboxChannel(store)` from `@openprim/notifications/inbox`, with a store of your own | gone. Write the channel yourself: `{ channel: 'inbox', send: async (message, recipient) => … }`, which saves the message with your `store.put` and gives `{ ok: true, id }` |
  | `createEmailChannel` from `@openprim/notifications/email` | `emailChannel` |
  | `createWebPushChannel` from `@openprim/notifications/webpush` | `webPushChannel` |
  | `createRealtimeClient({ url, ...more })` from `@openprim/realtime/client` | `createRealtime(url, { ...more })` |
  | `makeQueueConsumer` from `@openprim/realtime/server` | `createQueueConsumer` |
  | `RealtimeClientOptions` from `@openprim/realtime/client` | `RealtimeOptions` |
  | `makeQuerierRecordStore` from `@openprim/record-store/querier` | `dbRecords` |
  | `makeD1RecordStore` from `@openprim/record-store/d1` | `d1Records` |
  | `makeInMemoryRecordStore` from `@openprim/record-store` | `createMemoryRecords` |
  | `createTriadRbac` from `@openprim/tenancy/rbac-triad` | `dbRoles` |
  | `createR2Storage({ bucket, ...more })` from `@openprim/uploads/storage-r2` | `r2(bucket, { ...more })` |
  | `createR2MultipartStorage({ bucket, ...more })` from `@openprim/uploads/multipart-r2` | `r2Multipart(bucket, { ...more })` |
  | `createPostgresStorage` from `@openprim/uploads/storage-postgres` | `postgresStorage` |
  | `CreateR2StorageOptions` from `@openprim/uploads/storage-r2` | `R2Options` |
  | every name with `Seller` in it from `@openprim/commerce-marketplace/settlement`, `@openprim/commerce-marketplace/documents`, `@openprim/commerce-marketplace/purchase`, `@openprim/commerce-marketplace-react/settlement`, such as `applySeller` | the same with `Vendor`, such as `applyVendor` |
  | `PaypalProvider`, `MorningProvider` and `MockInvoiceProvider` as classes, for `new`, `extends` or `instanceof` | only types. `paypal(options)`, `morning(options)` and `createMockInvoicing(issue)` make them |
  | `stripe(options)` from `@openprim/billing/stripe` and `morning(options)` from `@openprim/billing/morning`, with options of the type `unknown` | the options need their type: `StripeCreds` or `MorningCreds` |
  | `getProvider`, `setProviderFactories`, and the types `BillingProviderName`, `ProviderFactory` and `ProviderFactories` from `@openprim/billing` | gone. Call `stripe(options)`, `morning(options)` or `paypal(options)` from its own path |
  | `getAdapter`, `registerMarketingAdapter`, and the types `MarketingAdapterName`, `MarketingAdapterFactory` and `MarketingAdapterDeps` from `@openprim/marketing` | gone. Call `brevo(options)` or `createSelfManaged(options)` from its own path, with `complianceStore` in the options |
  | `createSharedCache({ backend: createRedisBackend(redis), lock: createRedisRefreshLock(redis), namespace })` | `createSharedCache({ ...sharedRedis(redis), namespace })` |
  | `defineForm(form)` from `@openprim/forms` gives `{ ok, value }` | it gives the form, or throws a `FormDefinitionError`. `parseForm(form)` gives `{ ok, value }`, for a form out of your database |
  | `client.subscribe(listener)` and `client.retain()` of `@openprim/realtime/client`, for one kind of event | `const stop = live.on('order.paid', listener)`, which connects, too. The others stay |
  
  The import paths:
  
  | Before | After |
  |---|---|
  | `@openprim/db/postgres/node-pg` | `@openprim/db/node-pg` |
  | `@openprim/db/postgres/postgres-js` | `@openprim/db/postgres-js` |
  | `@openprim/db/postgres/neon-serverless` | `@openprim/db/neon-serverless` |
  | `@openprim/db/postgres/pglite` | `@openprim/db/pglite` |
  | `@openprim/db/sqlite/d1` | `@openprim/db/d1` |
  
  And the words in options, props and results. The columns in your database keep their names:
  
  | Before | After |
  |---|---|
  | `quantity` of a line in `@openprim/tax/calculator` and `/line-pricing`, of a `DocumentLineItem` in `@openprim/invoicing`, and of a line in `preparePurchase` and `PurchaseView` | `qty` |
  | `seller` of a `MarketplaceCatalogItem` | `vendor` |
  | `sellers` of `PurchaseSettlementFacts` | `vendors` |
  | `listAudit(db, { actor })` | `listAudit(db, { actorId })` |
  | `listAudit(db, { tenant })` | `listAudit(db, { tenantId })` |
  | `{ account, tenancy }` in `@openprim/entitlements` | `{ account, tenantId }` |
  | `<CartProvider initialCart>` | `<CartProvider initialData>` |
  | `<AuthProvider initialUser>` | `<AuthProvider initialData>` |
  | `onChange` of the editors in `@openprim/fields-react`, and of `<LanguageSwitcher>` | `onValueChange` |
  | `fetchImpl` in the options of `@openprim/mail`, `@openprim/marketing/brevo` and `stripeTax` | `fetch` |
  
  What TypeScript does not show, so search your code for it:
  
  - **`listAudit` with a filter that you build before the call,** such as `const filter = { tenant, limit }`. It throws until you write `tenantId` and `actorId`.
  - **`fetchImpl` in options that you build before the call.** It is not read any more, so the request goes out through the normal `fetch`. Look at your tests first.
  - **The clients of `@openprim/db` with the old options behind the new name.** `pglite({ dataDir })` and `d1(binding, { schema })` compile, but take the object for your tables. Write `pglite(undefined, { dataDir })` and `d1(binding, schema)`.
  - **The `field` of an error.** For a line without a right number of pieces it is `qty`, in `@openprim/tax` and in a marketplace purchase, and `line.qty` in `@openprim/invoicing/documents`.
  - **The `name` of an error.** `SellerSettlementError` is `VendorSettlementError`, and `SellerBindingError` is `VendorBindingError`. Every `code` is the same as before.
  - **A form with a mistake in it.** `defineForm` throws, so a file that has such a form does not load any more.
  - **JavaScript without types.** All words in the table above are ignored under their old name, or refused.

### Patch Changes

- ed8b69f: One client for Neon that can also do transactions: `neon(url, schema)` from `@openprim/db/neon`. A query goes over HTTP, and a transaction opens a connection for itself and closes it at the end. So you no longer need one client for reading and another one for writing, and it fits every package that asks for transactions.
  
  | Before | After |
  | --- | --- |
  | `import { createNeonHttpClient } from '@openprim/db/postgres/neon-http'` or `'@openprim/db/neon-http'` | `import { neon } from '@openprim/db/neon'` |
  | `createNeonHttpClient({ connectionString, schema })` | `neon(connectionString, schema)` |
  | `createNeonHttpClient({ connectionString, schema, fetchOptions, logger })` | `neon(connectionString, schema, { fetchOptions, logger })` |
  | `createNeonServerlessClient({ connectionString, schema })` for each transaction, and `close()` | `neon(connectionString, schema).transaction(…)` |
  | `NeonHttpFetchOptions` | `NeonOptions['fetchOptions']` |
  
  **Update all `@openprim` packages together with this one.** A package from before this change takes `neon` for a client without transactions, and may then write without one.
  
  `neonServerless` stays, for connections that you keep open or prepare yourself.
- 8d5772a: `db.execute(…)` gives a plain list of rows with every client of this package, in a transaction and outside of one. Before, it was a list in a transaction and with postgres-js, and an object with `rows` everywhere else.
  
  | Before | After |
  | --- | --- |
  | `const { rows } = await db.execute(query)` | `const rows = await db.execute(query)` |
  | `(await db.execute(query)).rows[0]` | `(await db.execute(query))[0]` |
  | `Array.isArray(result) ? result : result.rows` | `result`. A helper like this still runs until you delete it, but TypeScript no longer knows `result.rows` |
  | `(await db.execute(query)).rowCount`, also `rowsAffected`, `affectedRows` or `count` | `(await db.execute(query)).length`, with `RETURNING id` at the end of the query |
  | `await db.batch([db.execute(query)])` of the Neon client gives an object with `rows` for it | gives the rows |
  | `(await fromDrizzle(db).execute(query)).rows` | `await fromDrizzle(db).execute(query)` |
  | `(await withTransactionIdentity(db).execute(query)).rows` | `await withTransactionIdentity(db).execute(query)`. It changes the client that you give it |
  | `{ execute(query): PromiseLike<unknown> }` as the `db` of `createFirstAdmin` | `Executes` from `@openprim/db`. Every client of `@openprim/db` fits it |
  
  TypeScript shows the code that has to change, except where a cast hides it. So also search for `as { rows` and `as any` beside `execute`.
  
  - **Update all `@openprim` packages together with this one,** because they now count on it.
  - **Give the packages a client of `@openprim/db`, or your own through `fromDrizzle(db)`.** A plain Drizzle client no longer fits, because its `execute` gives what its driver gives.
  - Your own Drizzle client stays as it is.
  - New types: `Executes` for a function that only runs SQL, `PgliteClient` for what `pglite` gives, and `PostgresJsClient` for what `postgresJs` gives. So you can export a function that returns one of these clients.
  - A query of Drizzle, such as `db.update(…)` without `returning()`, still gives what the driver gives.
  - `db.$client.query(…)` belongs to the driver and still gives `rows`.
- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0

## 0.5.0

### Minor Changes

- e79eab1: The two stores that `settleCharge` and `ingestWebhook` need are in the package now, for Postgres with Drizzle. You don't have to write them from the SQL in our comments:
  
  ```ts
  import { dbIntents, dbWebhookEvents, pushSchema, reconcileOpenCharges } from '@openprim/billing/store-db'
  ```
  
  `dbIntents(db)` saves each charge before the provider hears of it, so a crash neither loses a payment nor takes it twice. `dbWebhookEvents(db)` keeps a webhook event from running twice. `pushSchema(db)` creates their tables, `charge_intents` and `webhook_events`. `reconcileOpenCharges` is for your timer: it asks the provider about charges that stayed open, books the ones that were paid and closes the ones that failed. It saves the amount that was paid and the provider's ID for the payment.
  
  - Stores of your own work as before. If your tables have the names and columns from our comments, you can switch and keep the data. `pushSchema` adds the columns `provider_ref` and `checked_at` to `charge_intents` if they are missing. It throws and changes nothing in a table that has the same name and doesn't fit.
  - A status of your own in `charge_intents` counts as open, so it never leads to a second charge. Only `settled` means paid, and only `settled` and `failed` are closed.
  - With more than one webhook address, give each store a name: `dbWebhookEvents(db, { name: 'shop' })`. Without one, the events you saved so far stay known.
  - `dbIntents` tells `settleCharge` what was paid under a charge key, so a request for another amount or currency throws `ChargeConflictError`.
- 02d5be3: Money that pays for nothing reaches your app, through the new `onProblem`. It gets the payment's ID, amount and currency, so a person can look at it and send it back.
  
  - **Pass `onProblem` to `ingestWebhook` of `@openprim/billing` and to your checkout.** One function fits both. Without it, such a payment is written to `console.error`.
  - `second_payment`: a buyer paid twice for one charge key with Stripe. The second payment has an entry of its own in the ledger, so the ledger is right before and after you send it back. `dispatch` doesn't get it when `onProblem` is set. This needs the new `@openprim/ledger`, and finds payments whose first one was booked with this version.
  - `late_payment`: money came for an order that had failed or was cancelled, and there is no `onLatePayment`. The webhook of `makeSettlementDispatch` answers 200 for both kinds now, once your app has them. It was a 500 until the provider gave up. When `onProblem` throws, the event comes again.
  - Only two payment intents of Stripe are two payments for certain. With other IDs it can be one payment under two names, such as `pi_1` and `ch_1`. Such a payment is not booked again, and `console.error` tells you to look at both.
  
  **`@openprim/billing/subscriptions`: return `paymentId` from `parseWebhook`, the provider's ID for the payment, the same one in every event about it, and `paidAt`.** Each payment is booked by itself then, also when there are several in a month. Payments that are booked under the month are recognised. The event you get back has the payment as `chargeKey` and `providerRef`; find the subscription by `subscriptionId`. Without `paymentId`, one payment per month is booked as before, and another event for that month is written to `console.error`. If you had plans that charge more than once a month, compare your ledger with the provider's list of payments.
  
  In `@openprim/ledger`, `appendEntry` takes `returnExisting`, and says in `existing` what is saved under a key that is taken.
- 64b5a99: Webhooks check more, and every payment and refund counts once. **Update `billing` and `ledger` together, and stop the old version before the new one takes webhooks.** With an older `ledger`, a payment or refund that may be booked already throws `LedgerOutdatedError` and says which version to install. **If you pass a function of your own around `appendEntry`, pass `appendEntry.knowsSameAs` on, too:** `{ appendEntry: Object.assign(yours, { knowsSameAs: appendEntry.knowsSameAs }) }`. `{ appendEntry }` fits as it is now, without a cast.
  
  **PayPal subscriptions**
  
  - **Try one payment and one refund in PayPal's sandbox before you go live.** This part follows PayPal's documentation and was tested against a copy of its API, not with a real account yet.
  - `PAYMENT.SALE.COMPLETED` and `PAYMENT.SALE.REFUNDED` are looked up in PayPal's API, and the event has what PayPal says there. When that isn't possible nothing is booked, and PayPal sends the message again. The provider that takes your webhooks needs the real `clientId` and `clientSecret`, and `apiBaseUrl` for the sandbox.
  - `chargeKey` of such a payment is PayPal's ID for it, the same as `providerRef`. It was the subscription and the month. **If `dispatch` looks something up by `chargeKey`, use `event.subscriptionId` for the subscription, and `event.providerRef` for the payments you have already.** `settlementPreflight` still gets the subscription and the month as `chargeKey`, so a lookup there works as before. `event.subscriptionId` is the better way there, too. Each payment has an entry of its own in the ledger, also when there are several in a month. Entries of earlier versions are recognised and not booked again.
  - **If your plans charge more than once a month, compare your ledger with PayPal's list of payments.** This books the missing ones, and leaves out what is there, also under the month:
  
    ```ts
    for (const { id, state, at, gross } of await paypal.listSubscriptionTransactions({ subscriptionId, startAt, endAt })) {
      if (state !== 'COMPLETED') continue // Look at refunded ones yourself.
      const amount = Number(gross.amountMinor)
      await confirmSettlement(id, { amount, currency: gross.currency, providerRef: id, subscriptionId, period: at.slice(0, 7), paidAt: at }, { ledger, db })
    }
    ```
  - A refund event names the payment in `providerChargeId`, and the subscription.
  - `PAYMENT.CAPTURE.REFUNDED` is looked up, too. It still has the kind `other`, and `raw.resource` is the refund as PayPal's API has it.
  - `refundSale` returns `refundKey`, the one that the webhook has for the same refund. **If you book the answer, book it under that key** and pass `providerRef`, `providerChargeId` and `requestKey`, the key you sent. The README has an example. Then it counts once, also when you book the event, and with an entry that an earlier version made under the month or under the key you sent.
  - **Do you keep booking the answer of `refundSale` under a key of your own?** `refundSale` sends the key to PayPal as the invoice number when it has only letters, digits and hyphens. The event has it as `requestKey`, so pass the whole event to `confirmRefund` and the refund counts once. PayPal's message doesn't know your key in these two cases. Skip its event in `dispatch` when you have booked the refund:
  
    - in the first four days after the update, for refunds you sent before it
    - for as long as your keys have other characters, such as `:`
  
    You have booked it when a refund of yours has `event.providerRef` as PayPal's ID. If you didn't save that ID, compare the payment (`event.providerChargeId`), the amount and the day.
  - **Did you book both the answer of `refundSale` and PayPal's message until now?** Then a refund can be in your ledger twice, under your key and under the subscription and the month. This lists the pairs. Compare them with PayPal before you correct anything, because two refunds of the same amount look alike:
  
    ```sql
    SELECT theirs.idempotency_key, yours.idempotency_key, theirs.delta, theirs.currency, theirs.created_at
    FROM ledger_entries theirs
    JOIN ledger_entries yours ON yours.delta = theirs.delta AND yours.currency IS NOT DISTINCT FROM theirs.currency
      AND yours.created_at BETWEEN theirs.created_at - INTERVAL '4 days' AND theirs.created_at + INTERVAL '4 days'
    WHERE theirs.delta < 0 AND theirs.idempotency_key LIKE 'refund:I-%' AND yours.idempotency_key NOT LIKE 'refund:I-%';
    ```
  - When PayPal describes a payment without its subscription, the list of the subscription's payments says whether it belongs there.
  - `reviseSubscription` returns the approval page of a plan change. When PayPal accepted the change but its link is an unknown one, the result has `approvalProblem`. Treat such a change as waiting.
  
  **All providers**
  
  - `dispatch` runs once for a payment or refund, also when the provider reports it in several events. **Your `DedupStore` gets two IDs for such an event now:** the event's own, and one for the payment or refund, which starts like `stripe:refund:` and has at most 64 characters. PayPal's events have a third one, for the delivery. The ID column has to be text, for 64 characters or more. If you test which IDs your store has, add these.
  - The payments and refunds you handled before the update have no such ID. When the provider sends another event about one of them, `dispatch` runs once more for it. The ledger still has it once.
  - A webhook message can have up to one mebibyte. PayPal's can be up to four days old.
  - Requests to PayPal and Morning don't follow redirects. One is an error like any other answer that isn't a success. Every request to PayPal has 15 seconds.
  - PayPal's certificates are read from its API hosts only.
  - Morning: `eventId` of a payment is `payment:` and Morning's ID for it. Any other event has `delivery:` and the ID of the delivery.
  - Stripe: events of connected accounts, and test events for a live key, have the kind `other`. If you take payments directly on connected accounts, handle them in `dispatch` with `event.raw`.
  - Stripe: a refund that fails after it succeeded has the new kind `refund_failed`. Until now it was `other`, and `raw` is still there. A `switch` over all kinds needs a case for it. `confirmRefundFailed` books the money back. Subscribe your webhook to `refund.failed`.
  - `claimIntent` of your `IntentStore` can return `{ status: 'settled', amount, currency, providerRef }` instead of `'settled'`. **Change it, so that `settleCharge` can compare a repeated charge with what was paid.** It throws `ChargeConflictError` when they differ. A row with the status `pending` counts as `'pending'`.
  - PayPal: `refund` compares the payment with `chargeKey`, and IDs are checked before a request. Both are an `InvalidRequestError`.
- 1074e18: An order ends when its bank debit bounces or its voucher runs out, days after the buyer was done.
  
  **billing**
  
  - A payment that fails at Stripe is an event of the kind `payment_failed`. It says which charge it is, and why it failed. `onItsWay` is true when the buyer was done and the money should have come later. After a refused card it's false, and the buyer can try again.
  - **Does your `dispatch` look for `payment_intent.payment_failed` in events of the kind `other`?** Look for `event.kind === 'payment_failed'` now. `event.raw` is still Stripe's event. A `switch` over all kinds needs a case for it.
  
  **commerce-checkout**
  
  - `makeSettlementDispatch` marks the order `failed` when its payment was on its way. Subscribe your Stripe webhook to `payment_intent.payment_failed` for this.
  - **Do you reserve stock or a voucher for an order?** Give it back in the new `onFail`. It runs once per order, in the transaction that marks it failed.
  - Call `failCheckout` in your timer too, for orders that nobody paid. The README shows where.
  - With a `dispatch` of your own, call `failCheckout`. For an order from `preparePurchase`, call `recordPurchaseOutcome` with a cancelled outcome. The README shows both.
- 8fb9ccd: Reserve money now and take it later, with Stripe or PayPal. `stripeHolds` from `@openprim/billing/holds/stripe` and `paypalHolds` from `@openprim/billing/holds/paypal` have the same calls: `startHold`, `checkHold`, `captureHold` for all of it or a part, and `releaseHold`. A PayPal hold that is older than three days is renewed when you take the money.
- e06f56a: The PayPal adapter tells you more about refunds, and accepts the charge keys that `@openprim/commerce-checkout` makes.
  
  - `captureOrder` and `readCapture` return the `refunds` that PayPal lists for the order, also those made at PayPal's own site. `paypalRefundReference` tells you which of them are yours, `paypalEventRefund` reads the refund from its webhook event, and `paypalCaptureId` which payment it came from.
  - When PayPal refuses a refund and sent nothing, `refund` throws `RefundFailedError` with PayPal's reason. It was a `PaypalApiError` with status 422.
  - A charge key with more than the 108 characters that PayPal takes gets a clear error before the request.
- 767e478: Save a payment method and charge it later, with Stripe or PayPal. `stripeSaved` from `@openprim/billing/saved/stripe` and `paypalSaved` from `@openprim/billing/saved/paypal` have the same calls: `startSave` and `checkSave` for the buyer, `startCharge` and `charge` for you, and `removeMethod`. `settleSavedCharge` charges and books a payment in one call, and a repeated call takes the money once.
  
  `claimIntent` of your own `IntentStore` can return the row of an open charge, `{ status: 'pending' | 'failed', amount, currency, providerRef }`, instead of `'pending'`. `dbIntents` does. `settleCharge` treats it like `'pending'`, and `settleSavedCharge` knows with it which charges you closed. Your `recordProviderRef` should keep a `providerRef` that is there already.
- 2866930: Read, cancel and pay back a Stripe payment without a Stripe client of your own.
  
  - `stripe(…)` has `readCharge` and `cancelCharge`. Both say how the payment is, with the same kinds as PayPal's `captureOrder`. Close an order only when `cancelCharge` says `cancelled`, because the buyer can be faster.
  - `refund` takes `{ refundKey, providerChargeId, amount }` when you leave out `resolvePaymentIntentId`. It finds a refund it sent before under the same key, also after Stripe has forgotten it, and takes a seller's share back when the payment gave them one. With `resolvePaymentIntentId` nothing changes.
  - The options of `stripe` have types now. An option with a wrong name still compiles, but the result has only the calls that every provider has.

### Patch Changes

- 37b7830: One place turns our errors into answers for your visitors:
  
  ```ts
  import { errorResponse } from '@openprim/util/errors'
  
  app.onError((error) => errorResponse(error, texts))
  ```
  
  - Every answer has the same shape: `{ error: { code, message, fields: [{ field, code, message }] } }`.
  - `texts` is your own list from code to text. Visitors never read our messages.
  - Each error that a visitor may know about has its status now. Everything else is a 500 without details.
  - `publicError(error)` gives you the code, the status and the fields if you write the answer yourself.
  
  Your own checks, such as `isOrderNotFoundError`, work as before.
- Updated dependencies [2458cf4]
- Updated dependencies [4a081aa]
- Updated dependencies [37b7830]
  - @openprim/util@0.5.0

## 0.4.0

### Minor Changes

- a20f776: Installing `@openprim/billing` no longer installs `@openprim/ledger`, `@openprim/db`, `drizzle-orm`, `@openprim/jobs` and `@openprim/tax`. If your own code imports one of them, like `appendEntry` from `@openprim/ledger` in the README, run `npm install @openprim/ledger` (or the one you import) unless your `package.json` already lists it.
  
  The type of the database you pass in comes from Drizzle. Without `drizzle-orm`, TypeScript can't check it.

### Patch Changes

- 2d4db51: A Stripe refund is booked once in your ledger, also when your app books it after `executeRefund` and from the webhook. Until now it could be booked twice then, because the two used different keys. The refund itself went out once.
  
  **Update all three packages together, everywhere you book refunds.** `confirmRefund` recognises refunds that earlier versions booked, under either key, so an old webhook that arrives again or a repeated `executeRefund` adds nothing. Refunds that are open while you update are fine, too. But as long as an old version runs beside the new one, for example the shop beside a new webhook, a refund can still be booked twice.
  
  **If you did both, look for entries that are already wrong.** The README of `@openprim/commerce-orders` has [a query that finds them](https://github.com/openprim/openprim/tree/main/packages/commerce-orders#find-refunds-that-were-booked-twice) and shows how to correct them. Look at each one first, because a seller's share as high as the refund shows up, too.
  
  What you may need to change:
  
  - Pass the whole result or event to `confirmRefund`, not some of its fields. The new fields `providerChargeId` and `requestKey` help to find an earlier entry without reading the whole ledger.
  - If you book in a transaction at `repeatable read` or `serializable`, it can fail when somebody else has just booked the same refund, instead of booking it twice. Run the whole transaction again when Postgres reports `40001`. `recordOrderRefundOutcome` reports `ORDER_FINANCE_INTEGRITY` then, and you can run it again as well.
  - At these levels, `appendEntry` throws the new `LedgerIsolationError` when it doesn't know all keys of a refund. That happens with only some of the fields, or with the result of a refund that an earlier version finished. Running it again doesn't help, so book the refund outside that transaction.
  - If you book sellers' shares under the same refund, use `appendEntry` for them. `confirmRefund` is for the refund itself, and takes a share as high as the whole refund for it.
  - If your tests use their own stand-in for Stripe, it needs `paymentIntents.retrieve` now. `billing/stripe` reads the payment before it sends a refund. If your API key may not read payments, refunds work as before.
  - If you write your own `ledger` for billing, support the new `sameAs` of `appendEntry`. It holds the other keys of an entry.
  
  A refund of a purchase, which `recordPurchaseRefundOutcome` or `recordOrderRefundOutcome` books, counts once together with the webhook, too.
  
  A refund can still be booked twice when the shop and the webhook both book it, and
  
  - your app sends refunds with a key of its own, or saved the entry under the key of the request,
  - somebody changed the `chargeKey` in the payment's metadata at Stripe afterwards, or
  - the shop's API key may not read payments and the webhook's may.

## 0.3.0

### Minor Changes

- afd3b5e: Take the money of a one-time PayPal payment. Until now `charge` created the order and the buyer approved it, but nothing collected it.
  
  - `PaypalProvider.captureOrder({ chargeKey, providerRef, amount, currency })` collects an order the buyer approved. It compares the amount and currency with what you asked for, and tells you when the payment was refunded. The README has a complete example, from the button to the paid order.
  - `readCapture` tells you what PayPal has taken for an order, and takes nothing itself.
  - `paypalOrderId(event)` gives you the PayPal order a webhook event is about, so you can find your own payment and call `captureOrder`.
  - `charge` accepts `paypal: { returnUrl, cancelUrl }`, so PayPal can send the buyer back to your site.
  - `merchantId` in the PayPal credentials makes `captureOrder` take money only for your own account. Set it.
  - `ChargeFailedError` and `isChargeFailedError` tell you that this payment can't succeed any more.

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- afd3b5e: `ingestWebhook` answers a PayPal webhook with a wrong or missing signature with 400, as it does for Stripe and Morning. It was 500, which looked like a fault in your app.
- Updated dependencies [3dd68e8]
- Updated dependencies [14d2d0d]
  - @openprim/ledger@0.1.7
  - @openprim/tax@0.2.0

## 0.2.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
- Updated dependencies [c8558d1]
  - @openprim/db@0.3.2
  - @openprim/jobs@0.3.2
  - @openprim/ledger@0.1.6
  - @openprim/tax@0.1.4
  - @openprim/util@0.4.2

## 0.2.0

### Minor Changes

- Payment fixes. Update your webhook store and check your PayPal refunds.
  
  - `DedupStore.claim(eventId, claimToken)` returns `won`, `processed` or `in_flight`. An event in flight is answered with 503, so the provider delivers it again. Add a nullable `claim_token` column and `releaseClaim(eventId, claimToken)`; the SQL is in the type's documentation.
  - PayPal `reconcileRefund` only looks a refund up. It finds refunds sent by this version or later; look earlier ones up at PayPal. For subscription payments, `refundSale` replaces `reconcileSaleRefund`.
  - A refund with a status this version does not know stays pending. `reconcileRefund` accepts `chargeKey` and then returns the same `refundKey` as `refund`.
  - PayPal `refund` confirms a completed refund when the answer has no amount, and the default client works on Cloudflare Workers.
  - Amounts in currencies without decimals, such as JPY, are whole units at PayPal. HUF and TWD amounts must be whole, too. Morning accepts only currencies with two decimals.
  - Stripe webhooks are verified on Cloudflare Workers. If you inject a Stripe client, it needs `webhooks.constructEventAsync`. Refund ids that start with `pyr_` are recognised.
  - Payout providers can have `checkPayout`, which runs before a payout is claimed.

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [e099997]
- Updated dependencies [4c833f6]
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0
  - @openprim/db@0.3.1
  - @openprim/jobs@0.3.1
  - @openprim/ledger@0.1.4
  - @openprim/tax@0.1.3

## 0.1.2

### Patch Changes

- 8567d13: Add `@openprim/util/outbound-fetch`: one outbound request with `redirect: 'manual'` (Cloudflare Workers refuse `redirect: 'error'` with a TypeError before any request), any 3xx or opaque redirect turned into `OutboundFetchError('redirect')` without following it, an optional request deadline (ended when the response arrives) and caller signal, bounded body reads with their own deadline (`remainingMs` gives what is left of a budget), deadlines that hold against a transport ignoring its signal and are refused above 2^31 - 1 ms (`OUTBOUND_MAX_TIMEOUT_MS`), typed `network` / `deadline` / `canceled` failures, an injectable fetch, and bounded body reads (16 MiB by default). The Google adapter (models.list and generateContent), the Resend adapter, the PayPal payout, subscription and refund requests and the Morning document reader now send through it, so they work inside Workers; before, every one of their requests failed there. The Google adapter also maps an HTTP 400 naming an invalid key (reason `API_KEY_INVALID` or "API key not valid") to `AuthError`, and a redirect to `FatalError`. A redirect answer to Resend is a non-retryable `MailProviderError`.
- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8d02d45]
- Updated dependencies [ea5991c]
- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/db@0.3.0
  - @openprim/jobs@0.3.0
  - @openprim/util@0.3.0
  - @openprim/ledger@0.1.2
  - @openprim/tax@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [a6d86c2]
- Updated dependencies [a84e4be]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/jobs@0.2.0
  - @openprim/db@0.2.0
  - @openprim/ledger@0.1.1
  - @openprim/tax@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.6.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `jobs` (0.1.2)
  - `ledger` (0.3.3)
  - `tax` (0.2.3)

### 0.6.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `jobs` (0.1.1)
  - `ledger` (0.3.2)
  - `tax` (0.2.2)

### 0.6.0

#### Minor Changes

- be0fc6b: Add read-only original Stripe PaymentIntent observation with bounded exact-source recovery and safe provider facts, without submitting another charge.
- ac9a443: Support explicit server-owned platform-charge refund routing without destination transfer/application-fee reversal, preserving the legacy Connect default and original-only recovery.

#### Patch Changes

- 4dc87dd: Keep Stripe refund reconciliation strictly read-only and tie its result to the original refund metadata, amount, currency and PaymentIntent, preserving canonical ledger keys.
- Updated dependencies [0aefe5a]
- Updated dependencies [5baae38]
  - `jobs` (0.1.0)
  - `db` (0.6.1)

### 0.5.0

#### Minor Changes

- 6193146: Add a sale-aware partial refund reconciliation operation for recurring PayPal
  subscription settlements. Fail closed on ambiguous or mismatched refund facts
  and on capture refunds without a known currency.

#### Patch Changes

- Updated dependencies [04866bc]
- Updated dependencies [5f61547]
  - `db` (0.6.0)
  - `ledger` (0.3.1)
  - `jobs` (0.0.6)
  - `tax` (0.2.1)

### 0.4.2

#### Patch Changes

- Updated dependencies [7e1eb26]
  - `tax` (0.2.0)

### 0.4.1

#### Patch Changes

- Updated dependencies [c71b134]
  - `ledger` (0.3.0)

### 0.4.0

#### Minor Changes

- 2e832cc: Add provider-neutral outgoing payouts on the existing PayPal adapter and an optional reviewed affiliate payout lifecycle. Requests snapshot recipients and currency, reserve funds and require explicit approval. Asynchronous, unclaimed and ambiguous payments remain reserved; reconciliation never submits again. Hosts must migrate the new affiliate_payout_transfers table before using the release, including legacy payout APIs, whose sweeper now excludes reviewed transfers. Automatic approval is explicitly opt-in and disabled by default.

#### Patch Changes

- Updated dependencies [2e832cc]
  - `ledger` (0.2.4)

### 0.3.0

#### Minor Changes

- af6da2b: Add typed PayPal subscription checkout, expanded snapshots, recurring revisions, lifecycle controls and exact transaction evidence through the existing provider transport. Validate approval origins, identities and response completeness without treating approval as payment.
  
  Add finite entitlement grants and scoped idempotent revocation. Expiry is now exclusive: a grant is inactive at its exact expiresAt timestamp (previously that instant was considered live).
  
  Expose read-only checkout recovery; transmit request IDs without assuming provider exactly-once creation. Hosts must reconcile uncertain creates rather than issue another create.

### 0.2.0

#### Minor Changes

- 34cfeef: Add Morning hosted payments and the `requires_redirect` charge-result variant.

### 0.1.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `jobs` (0.0.5)
  - `ledger` (0.2.3)
  - `tax` (0.1.3)

### 0.1.2

#### Patch Changes

- 1fd8651: Make the D1 atomicity capability truthful and stop advertising an interactive transaction the driver does not have.

  `db` — `createD1Client` no longer exposes a `transaction` member or `TransactionIdentity`, and is no longer assignable to `TransactionalDatabase`. Cloudflare D1 has no interactive transaction callback API, so the previous shape was a false claim that failed at runtime with `Failed query: begin`; D1 gets a typed atomic batch seam over exactly one real `binding.batch(...)` call instead. Genuinely transactional adapters (Postgres) keep the callback-minted transaction, exact identity semantics and rollback.

  The transaction handle splits in two: `Transaction<S>` is now the dialect-neutral mutation handle (`execute()` only), while the Postgres query-builder surface (`select`/`insert`/`update`/`delete`) lives on `PostgresTransaction<S>`. Callers that use query builders inside a transaction must type against `PostgresTransaction<S>`.

  `withTransactionIdentity` becomes public API. It was marked internal, yet every package's real-Postgres harness needs it to produce a value satisfying `TransactionalDatabase`, and three packages had resorted to importing it through a relative path into `db/src` — which breaks the moment these packages are consumed as published `dist`. Consumers that build their own driver client now have a supported way to brand it.

  Every downstream consumer is migrated: transaction parameters re-annotated, PG test harnesses branded through the public helper or rebuilt on the first-party adapters, and `PgliteTransactionalDatabase` now declares the `$client` the driver actually attaches.

  Two latent defects surfaced and are fixed, both the same shape — code reading one result shape through a cast that hid the mismatch from the compiler:

  - `content` — `taxonomy.ts` read `result.rows` behind an `as { rows?: unknown[] }` cast, so `isInSubtree` always returned false and the depth-cap query never matched. `moveTerm` would accept a parent inside its own subtree (creating a cycle) and allow a subtree past the depth cap, raising no error.
  - `affiliate` — `maturity-sweep.ts` cast every `execute()` result to `{ rows }`. Its opening probe short-circuits the sweep when empty, so on a handle returning the other shape the sweep silently promoted nothing and moved no money.

  Both now normalize both shapes rather than casting to one: `execute()` yields a plain row array inside a platform-wrapped transaction and the driver's `{ rows }` envelope on an unwrapped handle, and consuming code must tolerate either.

  Breaking at the seam, released as minor: these packages are pre-1.0.0 and stay 0.x until the deliberate public release.
- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
  - `db` (0.4.0)
  - `ledger` (0.2.2)
  - `jobs` (0.0.4)
  - `tax` (0.1.2)

### 0.1.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `jobs` (0.0.3)
  - `ledger` (0.2.1)
  - `tax` (0.1.1)

### 0.1.0

#### Minor Changes

- 560a46a: Remove the deprecated Sumit payment adapter and align billing with its Stripe-only contract.

  Removing a provider adapter breaks the public contract. Under 0.x that is a minor bump, not a patch.

  This release also returns `billing` to the 0.x line every other
  `*` package sits on. The 1.0.0 published from #78 was minted by the
  sibling-as-peer version cascade — since corrected, siblings are now regular `workspace:^`
  dependencies — not by a deliberate stable release. Every in-repo consumer resolves billing through
  the `workspace:` protocol, so the reset carries no cascade.

### 1.0.1

#### Patch Changes

- Updated dependencies [82fa39c]
  - `ledger` (0.2.0)

### 1.0.0

#### Major Changes

- 2626769: Add the `./subscriptions` subpath for recurring subscription providers and webhook settlement ingestion, and extend `ProviderEvent` to carry subscription settlement metadata.

#### Patch Changes

- b4ea296: Add a PayPal billing adapter with subscription lifecycle and webhook verification.
- Updated dependencies [a20f6f7]
  - `tax` (0.1.0)

### 0.0.3

#### Patch Changes

- Updated dependencies [1c03aba]
- Updated dependencies [70435a5]
  - `ledger` (0.1.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)
  - `jobs` (0.0.2)
  - `ledger` (0.0.2)
  - `tax` (0.0.2)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `db` (0.0.1)
  - `jobs` (0.0.1)
  - `ledger` (0.0.1)
  - `tax` (0.0.1)
