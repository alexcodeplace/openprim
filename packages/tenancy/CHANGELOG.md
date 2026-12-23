# @openprim/tenancy

## 0.2.0

### Minor Changes

- 62793f9: Installing `@openprim/tenancy` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/rbac-triad`, `/isolation-fk` or `/isolation-rls`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.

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

- Security fix for `createFkIsolation`. Upgrade if you use it with a Drizzle cache.

  - Where you clear a scoped query, replace `db.$cache.invalidate({ tags: 'items' })` with `db.$cache.invalidate({ tags: tenantCacheTag(tenantId, 'items') })`, once per tenant, with the tenant ID you pass to `scopeQuerier`. Import `tenantCacheTag` from `@openprim/tenancy/isolation-fk`.
  - Use `tenantCacheTag` for queries you build around a scoped one, too.
  - When every instance runs 0.1.5, clear your old plain tags once.
  - Scoped queries offer the methods that keep the tenant filter. Others throw `ScopeViolationError`.

## 0.1.4

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.1.3

### Patch Changes

- Security fix for `createFkIsolation`. Upgrade if you use it. It now applies the tenant filter in cases where it did not. `runInTenant` was not affected.

  What behaves differently:

  - Set operations (`union`, `unionAll`, `intersect`, `intersectAll`, `except`, `exceptAll`), lateral joins and `update … from` throw `ScopeViolationError`, even between two scoped queries.
  - An upsert whose `set` contains the tenant key throws `ScopeViolationError`.
  - An upsert that conflicts with another tenant's row succeeds but writes nothing.

  Use `createFkIsolation` for queries built with Drizzle's query builder. Use `runInTenant`, with a row-level security policy on each tenant table, for SQL you write yourself.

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

### 0.0.8

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.0.5

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.0.4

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

### 0.0.3

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `db` (0.0.1)
