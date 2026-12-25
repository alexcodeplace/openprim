# @openprim/ledger

## 0.3.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/db@0.5.5

## 0.3.1

### Patch Changes

- 69bc953: The README of each of these packages begins with an install line that has everything its first example needs, and the examples of `ai`, `cache` and `realtime` are new.
- c144438: Refunds in currencies without decimals. **Update both packages together.** `ledger` is an optional peer of `billing` now, so your package manager tells you when yours is too old. It doesn't install it for you.
  
  - **ISK and UGX with Stripe.** When Stripe reports a refund again that version 0.5.0 or earlier had booked, it is found, and not booked a second time. Those versions booked a hundred times the amount, as Stripe counts these two. The old entry stays as it is, so correct it with one of your own if you have not done that yet.
  - **`paypal.refundSale`** refunds a payment of a subscription in every currency that a subscription can have, such as JPY, HUF, TWD and CHF. Before, it knew six of them.
  
  In `@openprim/ledger`, `sameAs` of `appendEntry` takes `otherDeltas`: other amounts that the entry may be saved with.
- 9680577: Several servers can start at the same moment and all call `pushSchema`, or the other installers such as `pushAccountsSchema`. They create the tables one after the other. Inside a transaction of yours, the other servers wait until it has ended, so give every installer in it that transaction and not your `db`.
- Updated dependencies [69bc953]
  - @openprim/db@0.5.1

## 0.3.0

### Minor Changes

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
- 30b9117: The ledger only takes a database client that can do transactions, so that an entry is booked once when two callers come at the same moment. With another client, `dbLedger(db)` throws when you call it, before anybody pays, and `appendEntry(db, …)` before it saves anything.
  
  | Before | After |
  | --- | --- |
  | `appendEntry(db, …)` with `drizzle(…)` from `drizzle-orm/neon-http` | `appendEntry(db, …)` with `neon(url, schema)` from `@openprim/db/neon` |
  | the entry was saved without a transaction | `LedgerTransactionError`, with the guard `isLedgerTransactionError` |
  
  Every other client works as before.
- 0ba6d58: The locks in your database begin with the name of their package, such as `@openprim/commerce-cart:cart …`, so none of them can meet one of yours.
  
  **Stop the servers of the earlier version before you start this one.** They lock by the older names, so the two don't wait for each other. While both run, a change to a cart can get lost when another one comes at the same moment, one payment can get two orders from `createOrder` with `paid`, and a ledger entry with `sameAs` can be booked twice.

### Patch Changes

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
- Updated dependencies [8695031]
- Updated dependencies [d306041]
- Updated dependencies [85297d9]
- Updated dependencies [d46a863]
- Updated dependencies [ec20322]
- Updated dependencies [ed8b69f]
- Updated dependencies [064afb1]
- Updated dependencies [e09e69c]
- Updated dependencies [8d5772a]
- Updated dependencies [3d6782b]
- Updated dependencies [7d1405f]
- Updated dependencies [468f53e]
- Updated dependencies [8c5ba5a]
  - @openprim/db@0.5.0

## 0.2.0

### Minor Changes

- b30196f: Every package that keeps tables in Postgres can create them now, as the shop packages do:
  
  ```ts
  import { pushSchema } from '@openprim/audit'
  
  await pushSchema(db) // creates what is missing, and can run again
  ```
  
  | Import | Tables |
  | --- | --- |
  | `@openprim/affiliate` | links, referrals, entries, enrollments, payouts, transfers, fraud events |
  | `@openprim/audit` | `audit_log` |
  | `@openprim/auth/engine-custom` | `auth_users`, `user_sessions`, `service_tokens` |
  | `@openprim/auth/api-keys` | `api_keys` |
  | `@openprim/auth/oauth-provider` | `oauth_clients`, `oauth_codes`, `oauth_tokens` |
  | `@openprim/auth/engine-better-auth` | `platform_accounts`, `session`, `account`, `verification`, `jwks` |
  | `@openprim/auth/oidc-provider-better-auth` | the ones of the engine, and the seven for `oauth_…` |
  | `@openprim/entitlements` | `entitlements`, `entitlement_tier_grants` |
  | `@openprim/helpdesk` | `support_messages`, `support_state_transitions`, `support_attachments`, `sla_policies` |
  | `@openprim/jobs/db-poll`, `@openprim/jobs/outbox` | `jobs`, `outbox` |
  | `@openprim/ledger`, `@openprim/ledger/vesting` | `ledger_entries`, `wallet_balances`, `ledger_entry_vesting`, `wallet_vesting` |
  | `@openprim/menus` | `menus`, `menu_items` |
  | `@openprim/notifications/inbox` | `notifications` |
  | `@openprim/record-store/querier` | `record_store` |
  | `@openprim/tenancy/rbac-triad` | `tenancy_roles`, `tenancy_permissions`, `tenancy_role_permissions` |
  
  Several servers can call it at the same moment. It stops with an error before it changes anything in an `auth_users` or `oauth_codes` table that isn't ours.
  
  With Drizzle Kit you don't need it. The functions that return SQL text stay.

### Patch Changes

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
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0

## 0.1.8

### Patch Changes

- 62793f9: `drizzle-orm` is now marked as a required peer, because the main entry cannot load without it. You do not have to do anything: `@openprim/db`, which this package installs, already required it.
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

## 0.1.7

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.6

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c826ae4: Rewrite the description with the words people search npm for.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.1.5

### Patch Changes

- A column target has to match exactly one row. `debit` throws when it matches several, whatever their balances. Match by the primary key or by columns with a unique index.

## 0.1.4

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.1.3

### Patch Changes

- `debit` with a column target now applies its balance check in a case where it did not, and throws `InsufficientBalanceError` when the balance is too low. Upgrade if you use column targets. Wallet targets were not affected.

  A column target must match one row. `debit` throws when it would charge several.

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.3.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.3.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.3.1

#### Patch Changes

- 5f61547: Declare composite foreign-key targets as native table unique constraints so standard generated PostgreSQL migrations create them before foreign keys. Preserve existing key names, columns and all financial operations.
- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.3.0

#### Minor Changes

- c71b134: Add opt-in currency- and purpose-bound accounts, source-capped credit reversals and authentic spending reservations over the existing ledger and vesting mechanisms. Preserve explicit currency in guarded debit entries.

### 0.2.4

#### Patch Changes

- 2e832cc: Represent bigint wallet zero defaults as equivalent SQL literals so consumers can generate Drizzle migrations without BigInt serialization failures. Runtime bigint balances and accounting behavior are unchanged.

### 0.2.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.2.2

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
  - `db` (0.4.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.2.0

#### Minor Changes

- 82fa39c: Add a non-negative carried-debt vesting bucket that offsets future matured earnings, exposes derived net position, and rejects premature promotion.

### 0.1.0

#### Minor Changes

- 1c03aba: Add `/vesting` subpath — maturity-wallet vesting projection (Path-V): `accrueVesting`, `promoteEntries`, `recomputeWithdrawable`, `setEntryWithdrawableAt`, `getVesting`, the `walletVesting`/`ledgerEntryVesting` tables, and the structural `VestingInvariantError`/`isVestingInvariantError` guard. Core barrel unchanged.
- 70435a5: Add opt-in `/vesting` subpath: `wallet_vesting` companion table + `accrueVesting`, `promoteEntries`, `recomputeWithdrawable`, `setEntryWithdrawableAt`, `getVesting`. The maturity-wallet projection (pending/matured/withdrawable buckets + maturation sweep) now lives here as a ledger-owned opt-in capability so consumers no longer hand-roll divergent wallet tables.

  Core is additive and non-breaking: `appendEntry` and `debitWithRead` now also return the inserted entry id (`{ inserted }` → `{ inserted, id: string | null }`, `id` non-null iff a row was inserted). `debit`/`getBalance` are unchanged. First consumer: `affiliate`.

### 0.0.2

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `db` (0.0.1)
