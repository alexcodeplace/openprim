# @openprim/commerce-checkout

## 0.2.4

### Patch Changes

- Updated dependencies [a20f776]
- Updated dependencies [bc88422]
- Updated dependencies [2d4db51]
  - @openprim/billing@0.4.0
  - @openprim/commerce-fulfillment@0.3.0
  - @openprim/commerce-orders@0.3.1

## 0.2.3

### Patch Changes

- Updated dependencies [122580c]
- Updated dependencies [a405a2e]
- Updated dependencies [fe3045e]
  - @openprim/commerce-fulfillment@0.2.0
  - @openprim/commerce-orders@0.3.0
  - @openprim/db@0.3.3

## 0.2.2

### Patch Changes

- afd3b5e: Compare the currency of a payment with the currency of the order before it's marked paid, next to the amount. `settleCheckout` accepts the currency as its last argument.
- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [858f6e4]
- Updated dependencies [afd3b5e]
- Updated dependencies [1ef2100]
- Updated dependencies [14d2d0d]
- Updated dependencies [afd3b5e]
  - @openprim/billing@0.3.0
  - @openprim/commerce-cart@0.1.5
  - @openprim/commerce-catalog@0.1.5
  - @openprim/commerce-fulfillment@0.1.6
  - @openprim/commerce-orders@0.2.2
  - @openprim/tax@0.2.0

## 0.2.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
- Updated dependencies [c8558d1]
  - @openprim/billing@0.2.1
  - @openprim/commerce-cart@0.1.4
  - @openprim/commerce-catalog@0.1.4
  - @openprim/commerce-fulfillment@0.1.5
  - @openprim/commerce-orders@0.2.1
  - @openprim/db@0.3.2
  - @openprim/tax@0.1.4

## 0.2.0

### Minor Changes

- - `onSettle` runs once per order, however often the settlement arrives.
  - A settlement that arrives after a refund delivers only lines without a refund. A line that was refunded in part, or whose refund is pending, is reported with `FulfillmentIncompleteError`. If the buyer still gets some of it, call `fulfillOrder` with only that line and the quantity that is owed.
  - A payment is accepted when the provider reports its time in whole seconds.
  - The webhook store for tests uses a `claim_token` column.

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @openprim/billing@0.2.0
  - @openprim/commerce-fulfillment@0.1.4
  - @openprim/commerce-orders@0.2.0

## 0.1.3

### Patch Changes

- 4c833f6: `createPgDedupStore` from `@openprim/commerce-checkout/testing` takes any pool with a `query` method, such as a `pg` Pool.
- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/billing@0.1.3
  - @openprim/commerce-cart@0.1.3
  - @openprim/commerce-catalog@0.1.3
  - @openprim/commerce-fulfillment@0.1.3
  - @openprim/commerce-orders@0.1.3
  - @openprim/tax@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8567d13]
  - @openprim/db@0.3.0
  - @openprim/billing@0.1.2
  - @openprim/commerce-catalog@0.1.2
  - @openprim/commerce-cart@0.1.2
  - @openprim/commerce-fulfillment@0.1.2
  - @openprim/commerce-orders@0.1.2
  - @openprim/tax@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0
  - @openprim/billing@0.1.1
  - @openprim/commerce-fulfillment@0.1.1
  - @openprim/commerce-cart@0.1.1
  - @openprim/commerce-catalog@0.1.1
  - @openprim/commerce-orders@0.1.1
  - @openprim/tax@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `billing` (0.6.2)
  - `commerce-cart` (0.1.2)
  - `commerce-catalog` (0.3.2)
  - `commerce-fulfillment` (0.1.4)
  - `commerce-orders` (0.3.5)
  - `tax` (0.2.3)

### 0.2.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `billing` (0.6.1)
  - `commerce-cart` (0.1.1)
  - `commerce-catalog` (0.3.1)
  - `commerce-fulfillment` (0.1.3)
  - `commerce-orders` (0.3.4)
  - `tax` (0.2.2)

### 0.2.0

#### Minor Changes

- a8ba023: Expose read-only buyer-scoped recovery by the original preparation operation, preserving native purchase verification and all monetary state.

#### Patch Changes

- Updated dependencies [7caf0a0]
- Updated dependencies [be0fc6b]
- Updated dependencies [a4dc9df]
- Updated dependencies [b82bab3]
- Updated dependencies [ac9a443]
- Updated dependencies [4dc87dd]
  - `commerce-catalog` (0.3.0)
  - `billing` (0.6.0)
  - `commerce-cart` (0.1.0)
  - `commerce-fulfillment` (0.1.2)
  - `db` (0.6.1)
  - `commerce-orders` (0.3.2)

### 0.1.1

#### Patch Changes

- Updated dependencies [04866bc]
- Updated dependencies [6193146]
  - `db` (0.6.0)
  - `billing` (0.5.0)
  - `commerce-cart` (0.0.4)
  - `commerce-catalog` (0.2.1)
  - `commerce-fulfillment` (0.1.1)
  - `commerce-orders` (0.3.1)
  - `tax` (0.2.1)

### 0.1.0

#### Minor Changes

- 5cfc433: Compose server-authoritative physical purchases with original stock, promotion, funding, referral and durable outcome records.
- a917cb1: Add owner-scoped seller configuration and immutable settlement terms, with preserved original policy and per-seller payment/refund/confirmation source facts.

#### Patch Changes

- 5f09180: Add immutable order funding and component-capped split-tender refunds, and isolate managed orders from legacy recovery paths.
- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [cee623c]
- Updated dependencies [684b8b9]
  - `commerce-orders` (0.3.0)
  - `tax` (0.2.0)
  - `commerce-fulfillment` (0.1.0)
  - `billing` (0.4.2)

### 0.0.11

#### Patch Changes

- 889bb72: Preserve the original checkout identity and payment state across retries after catalog changes, with explicit conflict and legacy-recovery handling.
- d5e833c: Add a transaction-checked variant lifecycle with stable SKU identities, exact prices and archival. Public reads and new checkout attempts exclude archived variants while committed payment recovery remains stable. Price replacement now requires an active database transaction; variant wire data carries an explicit status.
- Updated dependencies [889bb72]
- Updated dependencies [d5e833c]
  - `commerce-orders` (0.2.0)
  - `commerce-catalog` (0.2.0)
  - `commerce-fulfillment` (0.0.7)

### 0.0.10

#### Patch Changes

- Updated dependencies [2e832cc]
  - `billing` (0.4.0)
  - `commerce-orders` (0.1.8)

### 0.0.9

#### Patch Changes

- Updated dependencies [af6da2b]
  - `billing` (0.3.0)
  - `commerce-orders` (0.1.7)

### 0.0.8

#### Patch Changes

- Updated dependencies [34cfeef]
  - `billing` (0.2.0)
  - `commerce-orders` (0.1.6)

### 0.0.7

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `billing` (0.1.3)
  - `commerce-cart` (0.0.3)
  - `commerce-catalog` (0.1.3)
  - `commerce-fulfillment` (0.0.6)
  - `commerce-orders` (0.1.5)
  - `tax` (0.1.3)

### 0.0.6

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
- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.
- Updated dependencies [1fd8651]
  - `db` (0.4.0)
  - `billing` (0.1.2)
  - `commerce-cart` (0.0.2)
  - `commerce-fulfillment` (0.0.5)
  - `commerce-orders` (0.1.4)
  - `commerce-catalog` (0.1.2)
  - `tax` (0.1.2)

### 0.0.5

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `billing` (0.1.1)
  - `commerce-cart` (0.0.1)
  - `commerce-catalog` (0.1.1)
  - `commerce-fulfillment` (0.0.4)
  - `commerce-orders` (0.1.3)
  - `tax` (0.1.1)

### 0.0.4

#### Patch Changes

- Updated dependencies [560a46a]
  - `billing` (0.1.0)
  - `commerce-orders` (0.1.2)

### 0.0.3

#### Patch Changes

- Updated dependencies [b4ea296]
- Updated dependencies [2626769]
- Updated dependencies [a20f6f7]
  - `billing` (1.0.0)
  - `tax` (0.1.0)
  - `commerce-orders` (0.1.1)

### 0.0.2

#### Patch Changes

- 34bcf42: Add INVALID_QTY error variant — validateCheckout now rejects non-integer or zero qty cart lines.
- Updated dependencies [20802ce]
  - `commerce-fulfillment` (0.0.3)

### 0.0.1

#### Patch Changes

- Updated dependencies [0b1a962]
- Updated dependencies [a9f2873]
  - `commerce-catalog` (0.1.0)
  - `commerce-orders` (0.1.0)
  - `commerce-fulfillment` (0.0.2)
