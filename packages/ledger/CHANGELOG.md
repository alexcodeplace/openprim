# @openprim/ledger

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
