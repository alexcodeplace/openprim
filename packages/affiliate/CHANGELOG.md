# @openprim/affiliate

## 0.2.3

### Patch Changes

- 62793f9: `drizzle-orm` is now marked as a required peer, because the main entry cannot load without it. You do not have to do anything: `@openprim/db`, which this package installs, already required it.
- Updated dependencies [a20f776]
- Updated dependencies [62793f9]
- Updated dependencies [2d4db51]
  - @openprim/billing@0.4.0
  - @openprim/ledger@0.1.8

## 0.2.2

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [afd3b5e]
- Updated dependencies [afd3b5e]
  - @openprim/billing@0.3.0
  - @openprim/ledger@0.1.7

## 0.2.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/billing@0.2.1
  - @openprim/db@0.3.2
  - @openprim/ledger@0.1.6
  - @openprim/util@0.4.2

## 0.2.0

### Minor Changes

- Payouts are never given back while it is unknown whether the money was sent.
  
  - `sweepStuckPayouts(db, minutes, executor?)` returns `{ reclaimed, unresolved }`. Look the unresolved payouts up at the provider and answer with `resolveStuckPayout`. `not_sent` is accepted a day after the payout started.
  - Your executor has to throw when the outcome is unknown, and return `ok: false` only if no money moved.
  - `settlePayout` checks the enrollment and the balance again and can return `PAYOUT_INACTIVE_ENROLLMENT` or `PAYOUT_FUNDS_CHANGED`. `cancelPayout` gives up a payout that was not sent.
  - `releaseUnsentPayout` frees a reviewed payout that never reached the provider, a day after it was sent off. If it turns out later that it was paid, the reference is stored and `PAYOUT_SENT_AFTER_RELEASE` is thrown.
  - A refund during a payout is taken off the restored balance.

### Patch Changes

- Updated dependencies
  - @openprim/billing@0.2.0

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Update the README.
- Updated dependencies [e099997]
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0
  - @openprim/db@0.3.1
  - @openprim/billing@0.1.3
  - @openprim/ledger@0.1.4

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/db@0.3.0
  - @openprim/util@0.3.0
  - @openprim/billing@0.1.2
  - @openprim/ledger@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0
  - @openprim/db@0.2.0
  - @openprim/billing@0.1.1
  - @openprim/ledger@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.3.4

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `billing` (0.6.2)
  - `ledger` (0.3.3)

### 0.3.3

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `billing` (0.6.1)
  - `ledger` (0.3.2)

### 0.3.2

#### Patch Changes

- d265c67: Share the existing bounded relative URL boundary and support safe same-origin payment continuations without allowing absolute HTTP redirects.
- Updated dependencies [d265c67]
- Updated dependencies [be0fc6b]
- Updated dependencies [ac9a443]
- Updated dependencies [4dc87dd]
  - `util` (0.6.0)
  - `billing` (0.6.0)
  - `db` (0.6.1)

### 0.3.1

#### Patch Changes

- Updated dependencies [04866bc]
- Updated dependencies [5f61547]
- Updated dependencies [6193146]
  - `db` (0.6.0)
  - `ledger` (0.3.1)
  - `billing` (0.5.0)

### 0.3.0

#### Minor Changes

- 4aa7416: Add reusable affiliate membership, consent history, program links and server-timed visitor-bound attribution receipts. The capability preserves existing enrollment and referral engines and does not imply completed purchase reward or payout verification.
- e5e84e9: Expose atomic reviewed-payout request/cancellation composition and a funding-locked source preflight without duplicating provider or ledger orchestration.
- 2533a6b: Compose durable signup attribution, sealed recipient-bound welcome incentives and immutable administrative reviews through existing modules.
- 769f5a2: Connect durable signup attribution to the existing source-verified conversion engine without requiring a surviving browser cookie or creating duplicate legacy earnings.
- 9c00348: Generalize reviewed payouts to explicit affiliate or ledger-account funding without a second payout engine. Account funds preserve currency, source identity, eligibility, and reservations through approval, uncertain outcomes, cancellation, and verified settlement. Add a transactional migration preserving existing affiliate payout rows and unrelated foreign keys, plus native concurrent consumer proof.
  
  The request/cancel contract now carries a discriminated funding source. Existing persisted affiliate requests retain their original source. Deploy the explicit payout-funding migration before using the updated runtime. Account-funded consumers must additionally install the ledger account schema. This pre-1.0 API change does not fabricate affiliate enrollment or convert store credit into cash.
- a315628: Add opt-in required signup screening so incentive composition can hold on unavailable checks while preserving ordinary signup behavior.
- f45b3cd: Add immutable pre-payment program attribution and source-verified purchase rewards through the existing currency-bound ledger accounts, including genuine EARN fraud context, cumulative refund reversal and explicit withdrawal authorization.

#### Patch Changes

- 5cfc433: Compose server-authoritative physical purchases with original stock, promotion, funding, referral and durable outcome records.
- `billing` (0.4.2)

### 0.2.1

#### Patch Changes

- c71b134: Limit the legacy withdrawable sweep to genuine affiliate sources so independent ledger account purposes and currencies are not reinterpreted or overwritten.
- Updated dependencies [c71b134]
  - `ledger` (0.3.0)
  - `billing` (0.4.1)

### 0.2.0

#### Minor Changes

- 2e832cc: Add provider-neutral outgoing payouts on the existing PayPal adapter and an optional reviewed affiliate payout lifecycle. Requests snapshot recipients and currency, reserve funds and require explicit approval. Asynchronous, unclaimed and ambiguous payments remain reserved; reconciliation never submits again. Hosts must migrate the new affiliate_payout_transfers table before using the release, including legacy payout APIs, whose sweeper now excludes reviewed transfers. Automatic approval is explicitly opt-in and disabled by default.

#### Patch Changes

- Updated dependencies [2e832cc]
- Updated dependencies [2e832cc]
  - `ledger` (0.2.4)
  - `billing` (0.4.0)

### 0.1.5

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `ledger` (0.2.3)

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
  - `ledger` (0.2.2)

### 0.1.3

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `ledger` (0.2.1)

### 0.1.2

#### Patch Changes

- Updated dependencies [82fa39c]
  - `ledger` (0.2.0)

### 0.1.0

#### Minor Changes

- 1c03aba: New L3 module `affiliate` — referral attribution, host-`CommissionPolicy` commission engine, accrual, payout behind the injected `PayoutExecutor` seam, maturity/withdrawable sweeps, plus `/schema`, `/fraud`, and opt-in `/security` subpaths. Sibling deps (`db`, `ledger`) declared as regular `workspace:^` dependencies; cross-package error identity via structural type-guards (no `instanceof`).
- 70435a5: Initial release of `affiliate` (L3 bolt-on): referral attribution, host-`CommissionPolicy`-driven commission engine, accrual, and payout behind a host `PayoutExecutor` seam, plus opt-in `/fraud` (referral-fraud pipeline + 13 adapters) and `/security` (cloaking, cookie-stuffing, coupon-poaching, brand-keyword, fingerprint, geo, referer, velocity) subpaths.

  Maturity-wallet projection is delegated to `ledger/vesting` — the module owns no credit-ledger/wallet-balance tables of its own; it records a denormalized `affiliate_entries.ownerId` side-row and consumes the ledger vesting capability. Deps: `db`, `ledger`.

#### Patch Changes

- Updated dependencies [1c03aba]
- Updated dependencies [70435a5]
  - `ledger` (0.1.0)
