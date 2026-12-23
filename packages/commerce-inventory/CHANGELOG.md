# @openprim/commerce-inventory

## 0.2.0

### Minor Changes

- 4965022: `putBack` puts returned goods back on sale. It only runs when your app calls it, because a returned item may be broken. Tell it the hold or the order line the item was sold from, and it refuses to put back more than was sold there. A retry with the same key counts once.
  
  **There is a new table, `stock_return`, so run `pushSchema` before you call it.** With Drizzle Kit, add `stockReturn` to your schema file if you list the tables one by one, then run `drizzle-kit generate` and `drizzle-kit migrate`.

### Patch Changes

- 5e66418: `reserve` no longer sells the last item twice when your transactions run at "repeatable read" or "serializable". At "read committed", the default of PostgreSQL, it was right already.
  
  At the two higher levels, the functions of this package now throw `StockReservationError` with the new code `STOCK_RESERVATION_RETRY` when another transaction was in the way, instead of the bare error of PostgreSQL. Run the whole transaction again then. The new `isRetryableStockError` recognises it, and also a conflict that PostgreSQL only reports at commit. A deadlock gives the same error at every level. If you have a retry loop that looks for the code of PostgreSQL in `error.cause.code`, it keeps working.
  
  A cart that asks for its hold again no longer gets one that is being released or swept at that moment. `updated_at` of the stock row now changes when stock is held. There is no migration.
- Updated dependencies [fe3045e]
  - @openprim/db@0.3.3

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- 858f6e4: Drizzle Kit makes the same indexes as `pushSchema` now. Five were missing from the tables:
  
  - `uq_active_holder` (unique) and `ix_active_sku` on `stock_reservation`
  - `ix_order_line_order` on `order_line`, `ix_refund_intent_order` on `refund_intent`
  - `uq_stock_location_default_per_tenant` (unique) on `stock_location`
  
  If you only use `pushSchema`, nothing changes. If you ran `drizzle-kit push` on tables that `pushSchema` made, it dropped these indexes: run `pushSchema` again after the update.
  
  If you use Drizzle Kit, run `drizzle-kit generate` and `drizzle-kit migrate` after the update. Two of the indexes are unique. If one holder has two open holds for one item, or one tenant has two default locations, the migration fails and changes nothing. The README of commerce-inventory shows how to find and release such holds.

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c826ae4: Rewrite the description with the words people search npm for.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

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

### 0.2.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.2.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.2.0

#### Minor Changes

- 2329db9: Add explicit source-backed payment commitments that retain stock during uncertain outcomes and resolve through the existing reservation ledger.

#### Patch Changes

- 5cfc433: Compose server-authoritative physical purchases with original stock, promotion, funding, referral and durable outcome records.

### 0.1.0

#### Minor Changes

- d5e833c: Add an opt-in ownership-preserving inventory write. Atomic row creation and locking prevent concurrent creators from having their stock reassigned, while the existing reservation-aware stock algorithm remains unchanged.

### 0.0.4

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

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
- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
