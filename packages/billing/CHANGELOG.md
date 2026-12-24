# @openprim/billing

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
