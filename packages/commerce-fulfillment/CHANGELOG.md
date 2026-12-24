# @openprim/commerce-fulfillment

## 0.4.0

### Minor Changes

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
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [942021e]
- Updated dependencies [4a081aa]
- Updated dependencies [37b7830]
- Updated dependencies [e06f56a]
- Updated dependencies [942021e]
- Updated dependencies [67bf27f]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/util@0.5.0
  - @openprim/commerce-orders@0.4.0

## 0.3.0

### Minor Changes

- bc88422: `fulfillOrder` sends each delivery message once, also when several callers deliver the order at the same time. `notify` gets the open transaction as its second argument, so your queue in the same database saves the message together with the step.
  
  If your `notify` uses the database, do that with this transaction instead of your own pool: deliveries at the same time could otherwise wait for each other's connections for ever.

### Patch Changes

- Updated dependencies [2d4db51]
  - @openprim/commerce-orders@0.3.1

## 0.2.0

### Minor Changes

- 122580c: `markSent` records that parcels left, with a tracking number and carrier if you have them. It works for administrators and for the vendor of the lines, refuses lines that were refunded, and changes nothing on a second click. `sent` in its result has the parcels that left with this call, for the mail to the buyer. With the last parcel a paid order becomes `fulfilled`. An order with a refund stays `partially_refunded`, and `everythingSent` tells you that it is complete.
  
  **There is a new column, `shipment.sent_at`, so run `pushSchema` or `drizzle-kit generate` and `drizzle-kit migrate` before you deploy this version.** Update the tables of commerce-orders in the same step. Carrier webhooks, `trackShipment` and the calls for manual delivery fill the column too. Parcels that left before have null there.

### Patch Changes

- Updated dependencies [a405a2e]
- Updated dependencies [fe3045e]
  - @openprim/commerce-orders@0.3.0
  - @openprim/db@0.3.3

## 0.1.6

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [858f6e4]
- Updated dependencies [1ef2100]
  - @openprim/commerce-orders@0.2.2

## 0.1.5

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/commerce-orders@0.2.1
  - @openprim/db@0.3.2
  - @openprim/util@0.4.2

## 0.1.4

### Patch Changes

- `fulfillOrder` and `createManualShipment` do not deliver a line that was refunded in full or whose full refund is pending. With `{ automatic: true }`, `fulfillOrder` leaves out lines with a refund of a part, too.
- Updated dependencies
  - @openprim/commerce-orders@0.2.0

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [e099997]
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0
  - @openprim/db@0.3.1
  - @openprim/commerce-orders@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/db@0.3.0
  - @openprim/util@0.3.0
  - @openprim/commerce-orders@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0
  - @openprim/db@0.2.0
  - @openprim/commerce-orders@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.4

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `commerce-orders` (0.3.5)

### 0.1.3

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `commerce-orders` (0.3.4)

### 0.1.2

#### Patch Changes

- Updated dependencies [d265c67]
  - `util` (0.6.0)
  - `db` (0.6.1)
  - `commerce-orders` (0.3.2)

### 0.1.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)
  - `commerce-orders` (0.3.1)

### 0.1.0

#### Minor Changes

- cee623c: Add explicit configured shipping quotes and transaction-safe manual delivery/pickup capabilities, with seller-scoped composition and buyer-confirmed handoff facts.

#### Patch Changes

- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [cee623c]
- Updated dependencies [684b8b9]
  - `commerce-orders` (0.3.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [889bb72]
  - `commerce-orders` (0.2.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `commerce-orders` (0.1.5)

### 0.0.5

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
  - `commerce-orders` (0.1.4)

### 0.0.4

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `commerce-orders` (0.1.3)

### 0.0.3

#### Patch Changes

- 20802ce: Make `expiresAt` optional in `StorageAdapter.signedUrl` return type — session+grant gated download routes do not enforce TTL-based expiry.

### 0.0.2

#### Patch Changes

- Updated dependencies [a9f2873]
  - `commerce-orders` (0.1.0)
