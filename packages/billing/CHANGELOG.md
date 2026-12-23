# @openprim/billing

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
