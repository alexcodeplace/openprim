# @openprim/commerce-marketplace

## 0.1.8

### Patch Changes

- Updated dependencies [bc88422]
- Updated dependencies [2d4db51]
  - @openprim/commerce-fulfillment@0.3.0
  - @openprim/commerce-orders@0.3.1

## 0.1.7

### Patch Changes

- Updated dependencies [122580c]
- Updated dependencies [a405a2e]
- Updated dependencies [4965022]
- Updated dependencies [5e66418]
- Updated dependencies [fe3045e]
  - @openprim/commerce-fulfillment@0.2.0
  - @openprim/commerce-orders@0.3.0
  - @openprim/commerce-inventory@0.2.0
  - @openprim/db@0.3.3

## 0.1.6

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [858f6e4]
- Updated dependencies [1ef2100]
  - @openprim/commerce-catalog@0.1.5
  - @openprim/commerce-fulfillment@0.1.6
  - @openprim/commerce-inventory@0.1.5
  - @openprim/commerce-orders@0.2.2

## 0.1.5

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/commerce-catalog@0.1.4
  - @openprim/commerce-fulfillment@0.1.5
  - @openprim/commerce-inventory@0.1.4
  - @openprim/commerce-orders@0.2.1
  - @openprim/db@0.3.2

## 0.1.4

### Patch Changes

- - Older payout details that arrive late do not replace newer ones.
  - Approving and suspending a seller at the same moment cannot overwrite each other.
  - `getVendorOrders` shows a vendor their own part of each order.
- Updated dependencies
- Updated dependencies
  - @openprim/commerce-fulfillment@0.1.4
  - @openprim/commerce-orders@0.2.0

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/commerce-catalog@0.1.3
  - @openprim/commerce-fulfillment@0.1.3
  - @openprim/commerce-inventory@0.1.3
  - @openprim/commerce-orders@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0
  - @openprim/commerce-catalog@0.1.2
  - @openprim/commerce-fulfillment@0.1.2
  - @openprim/commerce-inventory@0.1.2
  - @openprim/commerce-orders@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0
  - @openprim/commerce-fulfillment@0.1.1
  - @openprim/commerce-catalog@0.1.1
  - @openprim/commerce-inventory@0.1.1
  - @openprim/commerce-orders@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.4.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `commerce-catalog` (0.3.2)
  - `commerce-fulfillment` (0.1.4)
  - `commerce-inventory` (0.2.3)
  - `commerce-orders` (0.3.5)

### 0.4.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `commerce-catalog` (0.3.1)
  - `commerce-fulfillment` (0.1.3)
  - `commerce-inventory` (0.2.2)
  - `commerce-orders` (0.3.4)

### 0.4.0

#### Minor Changes

- 24d17e0: Allow a captured host policy check after original seller funding validation, within the existing payout claim. Default behavior and native financial invariants remain unchanged.
  
  Expose explicit bounded administrator review reads using the existing verified native seller-payout projection; owner-only reads remain unchanged.

### 0.3.0

#### Minor Changes

- 7caf0a0: Add copied bounded catalog batch reads and seller-aware public marketplace products with explicit market prices and stable pagination.

#### Patch Changes

- f014ef8: Support the public catalog read contract in genuine Platform transactions without changing visibility or hydration.
- cd36b8b: Preserve the known public promotion lifecycle error through the document-composed purchase boundary instead of masking a rejected offer as an internal failure.
- Updated dependencies [7caf0a0]
  - `commerce-catalog` (0.3.0)
  - `commerce-fulfillment` (0.1.2)
  - `db` (0.6.1)
  - `commerce-orders` (0.3.2)

### 0.2.1

#### Patch Changes

- 5f61547: Declare composite foreign-key targets as native table unique constraints so standard generated PostgreSQL migrations create them before foreign keys. Preserve existing key names, columns and all financial operations.
- Updated dependencies [04866bc]
  - `db` (0.6.0)
  - `commerce-catalog` (0.2.1)
  - `commerce-fulfillment` (0.1.1)
  - `commerce-inventory` (0.2.1)
  - `commerce-orders` (0.3.1)

### 0.2.0

#### Minor Changes

- cee623c: Add explicit configured shipping quotes and transaction-safe manual delivery/pickup capabilities, with seller-scoped composition and buyer-confirmed handoff facts.
- 7617971: Bind marketplace invoice and credit-note preparation to the original issuer, customer and verified purchase/refund source.
- 1b6a9c5: Compose original seller earnings, refund reversals and verified destinations through the existing currency-bound accounts and reviewed payout lifecycle.
- a917cb1: Add owner-scoped seller configuration and immutable settlement terms, with preserved original policy and per-seller payment/refund/confirmation source facts.

#### Patch Changes

- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [cee623c]
- Updated dependencies [2329db9]
- Updated dependencies [684b8b9]
  - `commerce-orders` (0.3.0)
  - `commerce-inventory` (0.2.0)
  - `commerce-fulfillment` (0.1.0)

### 0.1.0

#### Minor Changes

- d5e833c: Add a seller-owned atomic listing capability composing catalog variants and existing inventory. Validate ownership on each resource, preserve SKU identity, reject stock edits below buyer commitments and contain failures within authentic database transactions. Update dependent wire fixtures for explicit variant status.

#### Patch Changes

- Updated dependencies [889bb72]
- Updated dependencies [d5e833c]
- Updated dependencies [d5e833c]
  - `commerce-orders` (0.2.0)
  - `commerce-inventory` (0.1.0)
  - `commerce-catalog` (0.2.0)

### 0.0.4

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `commerce-catalog` (0.1.3)
  - `commerce-orders` (0.1.5)

### 0.0.3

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
  - `commerce-orders` (0.1.4)
  - `commerce-catalog` (0.1.2)

### 0.0.2

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `commerce-catalog` (0.1.1)
  - `commerce-orders` (0.1.3)

### 0.0.1

#### Patch Changes

- Updated dependencies [0b1a962]
- Updated dependencies [a9f2873]
  - `commerce-catalog` (0.1.0)
  - `commerce-orders` (0.1.0)
