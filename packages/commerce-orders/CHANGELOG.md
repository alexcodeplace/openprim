# @openprim/commerce-orders

## 0.4.0

### Minor Changes

- 942021e: `createOrder` works out what it only checked before. Leave out `subtotal`, `tax`, `discount`, `splits`, and the `lineTotal` and `currency` of each line. The sums have to add up to `total`, as before. `splits` is still needed when a line has a `vendorId`.
  
  - A line can have `lineTotal` without `unitPrice`, for a price that the pieces don't divide.
  - With `paid: { chargeRef }` an order starts as `paid`, for money that is there already. A payment can pay for one order only.
  
  Calls that give all fields work as before, and find the orders they made earlier.
- e06f56a: `recordRefund` from `@openprim/commerce-orders/returns` saves a refund that your payment provider has made already, for example on its own site. It sends no money, and saves the same refund once, also when your provider's webhook comes before the answer to `executeRefund`. Orders that belong to a purchase keep using `requestOrderRefund`. An order is `refunded` when its total or more went back.
- 942021e: An order goes back to the status it had when its refund fails at the bank, days after your provider made it.
  
  - **Call the new `recordRefundFailed` of `@openprim/commerce-orders/returns` when your webhook gets `refund_failed`**, next to `confirmRefundFailed`. The refund doesn't count any more, and vouchers and downloads can be used again. Save it with `recordRefund` when you have paid the buyer in another way.
  - `paypalCheckout` and `stripeCheckout` do it by themselves, and tell you through `report` that the buyer still waits. What wasn't delivered yet stays here until you decide.
  - The lines of a purchase keep what the buyer paid for them. So a line with a discount counts as refunded in full once all of that went back. Purchases made before this version stay as they are.
- 67bf27f: A refund ends the voucher or the download it was for, and buyers no longer get the split of an order.
  
  **Vouchers and downloads**
  
  - `redeemVoucher` throws `VoucherRefundedError`, and `issueDownloadToken` throws `DownloadRefundedError`. **Show your own message for them**, with `isVoucherRefundedError` and `isDownloadRefundedError`. While a refund is under way `error.pending` is true, and if the payment provider refuses it, the voucher or download works again.
  - When a part of a line was refunded, the rest stays usable: with one of three vouchers refunded, any two still work.
  - Refunds of a purchase with `requestOrderRefund` count as many units as their money pays back.
  - If your buyers may keep what they have after a refund, pass `allowRefunded: true`.
  - Both functions read the tables of commerce-orders now. If your database doesn't have them, pass `allowRefunded: true`.
  - `refundedUnits` of commerce-orders tells you how many units of each line were refunded.
  
  **Orders**
  
  - `getOrderById` and `listOrders` leave `splits` empty for a buyer. **If your server reads an order as its buyer and uses `splits`, read it with `{ isAdmin: true }`.** Vendors still get their own.
  - The `order` of a purchase has one split with the whole total, and no longer says how the money is shared out. Every version of `@openprim/commerce-checkout-react` reads it. The new one also reads a purchase without splits.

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
- Updated dependencies [e79eab1]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [02d5be3]
- Updated dependencies [64b5a99]
- Updated dependencies [1074e18]
- Updated dependencies [8fb9ccd]
- Updated dependencies [e06f56a]
- Updated dependencies [37b7830]
- Updated dependencies [767e478]
- Updated dependencies [2866930]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/billing@0.5.0

## 0.3.1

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
- Updated dependencies [a20f776]
- Updated dependencies [2d4db51]
  - @openprim/billing@0.4.0

## 0.3.0

### Minor Changes

- a405a2e: Orders keep more of what the buyer saw. `getOrderById`, `listOrders` and `createOrder` return `createdAt` and `paidAt`, and each line has `title`, `paidMinor` and `taxMinor`. Give them to `createOrder` when you have them. Everything is optional, and old orders have null there.
  
  **There are new columns, so run `pushSchema` or `drizzle-kit generate` and `drizzle-kit migrate` before you deploy this version.** It changes no existing data.
  
  - `createOrder` checks that the amounts of the lines and of shipping add up to the total and the tax, and refuses the order otherwise.
  - `executeRefund` has an exact limit for lines with `paidMinor`. Other lines keep the limit they had.
  - `taxEvidence`, `shippingTaxEvidence` and `taxRef` are saved with the order, for your invoices.
  - `markFulfilled` moves a paid order to `fulfilled`. An order with a refund keeps its status.
  - `commerce-orders-react` restores the new dates, names and amounts, and still works with a server that does not send them.

### Patch Changes

- Updated dependencies [fe3045e]
  - @openprim/db@0.3.3

## 0.2.2

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- 858f6e4: Drizzle Kit makes the same indexes as `pushSchema` now. Five were missing from the tables:
  
  - `uq_active_holder` (unique) and `ix_active_sku` on `stock_reservation`
  - `ix_order_line_order` on `order_line`, `ix_refund_intent_order` on `refund_intent`
  - `uq_stock_location_default_per_tenant` (unique) on `stock_location`
  
  If you only use `pushSchema`, nothing changes. If you ran `drizzle-kit push` on tables that `pushSchema` made, it dropped these indexes: run `pushSchema` again after the update.
  
  If you use Drizzle Kit, run `drizzle-kit generate` and `drizzle-kit migrate` after the update. Two of the indexes are unique. If one holder has two open holds for one item, or one tenant has two default locations, the migration fails and changes nothing. The README of commerce-inventory shows how to find and release such holds.
- 1ef2100: `executeRefund` has a limit per line now, also for administrators. Before, only the order total was checked, so 45.00 could go back on a line of 30.00. The limit is the line's own price, and the order's tax and shipping as far as other lines did not use them, so a refund of what the buyer paid is never refused. It throws `RefundExceedsPaidError` with the new `context.orderLineId`.
  
  If your app writes a refund for the whole order on its first line, spread it over the lines. The refund that gives back the last of the order may still be on any line. Nothing changes in the database.
- Updated dependencies [3dd68e8]
- Updated dependencies [afd3b5e]
- Updated dependencies [afd3b5e]
  - @openprim/billing@0.3.0

## 0.2.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c826ae4: Rewrite the description with the words people search npm for.
- Updated dependencies [3dd68e8]
  - @openprim/billing@0.2.1
  - @openprim/db@0.3.2

## 0.2.0

### Minor Changes

- Refund and access fixes. Run `pushSchema` before you deploy: `refund_intent` has the new nullable columns `lines`, `operation_id` and `result_key`.
  
  - A vendor can refund what was paid for their own lines, with their share of tax and discount. The vendor of a whole order can refund all of it.
  - `executeRefund` accepts `operationId`. Pass one per refund, and repeating the call returns the first result. Without it, a repeat of the same lines continues the pending refund.
  - A refund with an unknown outcome is not sent again after 23 hours. Pass your payment provider as `lookup` to `executeRefund` and `reconcileStuckRefunds` to settle it by reading it at the provider. `resolvePendingRefund` lets an administrator end one that the provider does not know.
  - A refund the provider refused for good no longer counts against the order. `reconcileStuckRefunds` returns `next`; pass it as `after` to continue.
  - `getOrderById` and `listOrders` show a vendor their own lines, splits, delivery steps and amounts.
  - `markPaid` returns whether this call made the order paid.
  - `lineRefundStates` tells for each line whether it was refunded in full, in part or not at all, or whether its full refund is pending.

### Patch Changes

- Updated dependencies
  - @openprim/billing@0.2.0

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/billing@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8567d13]
  - @openprim/db@0.3.0
  - @openprim/billing@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0
  - @openprim/billing@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.3.5

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `billing` (0.6.2)

### 0.3.4

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `billing` (0.6.1)

### 0.3.3

#### Patch Changes

- 867edd1: Observe both real-PostgreSQL charge-claim fixture outcomes immediately so the expected losing claim remains asserted without an unhandled rejection. Production charging behavior is unchanged.

### 0.3.2

#### Patch Changes

- Updated dependencies [be0fc6b]
- Updated dependencies [ac9a443]
- Updated dependencies [4dc87dd]
  - `billing` (0.6.0)
  - `db` (0.6.1)

### 0.3.1

#### Patch Changes

- Updated dependencies [04866bc]
- Updated dependencies [6193146]
  - `db` (0.6.0)
  - `billing` (0.5.0)

### 0.3.0

#### Minor Changes

- 5f09180: Add immutable order funding and component-capped split-tender refunds, and isolate managed orders from legacy recovery paths.
- 7e1eb26: Add configured exact per-line discount/tax pricing and explicit net shipping in immutable order snapshots.
- 684b8b9: Expose original status and error guards through a pure contract entrypoint and prevent order browser revival from loading persistence runtime.

#### Patch Changes

- 5cfc433: Compose server-authoritative physical purchases with original stock, promotion, funding, referral and durable outcome records.
- cee623c: Add explicit configured shipping quotes and transaction-safe manual delivery/pickup capabilities, with seller-scoped composition and buyer-confirmed handoff facts.
- `billing` (0.4.2)

### 0.2.0

#### Minor Changes

- 889bb72: Preserve the original checkout identity and payment state across retries after catalog changes, with explicit conflict and legacy-recovery handling.

### 0.1.8

#### Patch Changes

- Updated dependencies [2e832cc]
  - `billing` (0.4.0)

### 0.1.7

#### Patch Changes

- Updated dependencies [af6da2b]
  - `billing` (0.3.0)

### 0.1.6

#### Patch Changes

- Updated dependencies [34cfeef]
  - `billing` (0.2.0)

### 0.1.5

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `billing` (0.1.3)

### 0.1.4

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
  - `billing` (0.1.2)

### 0.1.3

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `billing` (0.1.1)

### 0.1.2

#### Patch Changes

- Updated dependencies [560a46a]
  - `billing` (0.1.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [b4ea296]
- Updated dependencies [2626769]
  - `billing` (1.0.0)

### 0.1.0

#### Minor Changes

- a9f2873: Re-export `ORDER_STATUSES` and `isOrderStatus` as runtime values from the package barrel (previously only the `OrderStatus` type was exported). Additive, no behavior change — lets wire-boundary consumers (e.g. `commerce-orders-react`'s `reviveOrder`) validate a transported `status` against the canonical status set via the core guard instead of an inline copy that can silently drift.
