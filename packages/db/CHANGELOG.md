# @openprim/db

## 0.4.0

### Minor Changes

- 2458cf4: Nobody is signed out by this version, except in two cases. Look at these first:
  
  - **You set `accessCookieName` in `createCustomEngine`, but keep the token in a cookie called `access_token`.** `getSession` now reads the cookie that the option names. Pass `accessCookieName: 'access_token'`, or visitors count as signed out.
  - **You wrote an engine of your own that throws for an expired token.** Return null from `verifySession` for a wrong or expired token, or throw `InvalidSessionError`. For any other error, `getSession` throws `SessionCheckError`, and these visitors see an error instead of the sign-in page.
  
  `@openprim/auth`:
  
  - `getSession` throws `SessionCheckError` when the session could not be checked, for example because the database did not answer. Answer it with a 503, and recognize it with `isSessionCheckError`. Null means that nobody is signed in.
  - `refreshCookieName` is gone. Delete it from your configuration.
  - A JWT from Better Auth, out of `/token` or the `set-auth-jwt` header, works for 15 minutes. Sessions last as long as before. **If one of your services accepts the JWT alone**, it refuses a visitor 15 minutes after the JWT was made, until your client gets the next one from `/token`. That takes no new sign-in. After a 401 from `/token`, ask `/get-session` before you send anybody to the sign-in page, because `/token` answers 401 in an outage, too. For a longer time, set `jwtExpiresInSeconds` in `createBetterAuthEngine`, for example `60 * 60 * 24` for a day.
  - A JWT that you gave out already keeps its time. To end them all, delete the rows of the table `jwks` and let your services load `/jwks` again. Nobody has to sign in again.
  - `createBetterAuthEngine` takes `rateLimit`, like `createCustomEngine`. It is asked for each sign-in with a password, from `signIn` and through `handler`.
  - `/oauth-provider`: a code that is redeemed a second time ends the token it gave. A client that sends the same code twice has to start the sign-in again.
  - `withOperatorSession` returns what your function returned, also when its session could not be deleted afterwards. Inside a transaction of yours it still throws the `cleanup` error, so that the transaction rolls back.
  
  `@openprim/db`: `withAdvisoryLock` needs a client in an open transaction, because the lock lasts as long as the transaction. Otherwise it throws `TransactionCapabilityError`. Call it inside `db.transaction` and pass `tx`.
  
  `@openprim/util`: `issueSessionCsrfToken` and `verifySessionCsrfToken` from `/csrf` make and check a token that belongs to one session. `verifyDoubleSubmit` works as before, and the README says how to use it.
- 71f90fd: Comments work on D1: pass the D1 client. `pushSchema(db)` creates the table, on Postgres and on D1, and `commentsD1Sql()` gives the statements for a D1 migration file.
  
  `getById` returns published comments. Pass the signed-in actor to also get that person's own comments, and a moderator to get any comment, as `list` already works. An edit by anyone but a moderator puts a published comment back to `pending`, so approve it again or run `moderate` on it.
  
  The `scope` option limits every read and change to your own SQL condition over the comments table. Anything but SQL is refused. `edit` and `setStatus` throw `CommentNotFoundError` for a comment that is removed meanwhile, and `remove` works also when a reply arrives at the same moment.
  
  **What you have to do:** if your moderation screen reads a comment with `getById`, pass the moderator as the third argument. If you pass `scope`, make sure it is a Drizzle `sql` condition.
  
  `@openprim/db/sqlite/d1` has the type `PortableQuerier`, for functions that take a PostgreSQL client or a D1 client, and `@openprim/db/locking` has `isD1Client`.
- 3eabd21: `createInTurn` from `@openprim/db/locking` runs a `CREATE … IF NOT EXISTS` on Postgres so that several servers can start at the same moment:
  
  ```ts
  await db.execute(createInTurn('CREATE TABLE IF NOT EXISTS visits (id text PRIMARY KEY)'))
  ```
- 62d6097: `fromDrizzle` lets the packages use the Drizzle client and the open transaction that your app already has, without a cast: `failOrder(fromDrizzle(tx), orderId, 'canceled')`. Your own handle stays as it is, and both write in the same transaction. The README says which two checks are missing in a transaction that you opened yourself.

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [4a081aa]
- Updated dependencies [37b7830]
  - @openprim/util@0.5.0

## 0.3.3

### Patch Changes

- fe3045e: A query that contains another query works inside a transaction. Before, it failed with `Cannot read properties of null (reading 'constructor')`, for every subquery, `exists`, `inArray` with a query, `with`, `unionAll` and the other set operations, and `$count` inside a select. Outside a transaction the same queries worked. A query kept after its transaction ended is still refused.

## 0.3.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/util@0.4.2

## 0.3.1

### Patch Changes

- 4c833f6: Works with `postgres` 3 or 4, so `npm install @openprim/db drizzle-orm` installs cleanly.
- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Update the README.
- Updated dependencies [e099997]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0

## 0.3.0

### Minor Changes

- 4aeb859: Add `@openprim/db/set-based` for Postgres: one statement for a whole set of keys or rows instead of one round trip per item. `anyOf` and `tuplesIn` build conditions that bind each list as one array parameter; an empty set matches nothing. `insertMany` and `upsertMany` write many rows with as few statements as the bind parameter limit allows (32767 by default, up to 65535 with `maxParams`) and return the rows written with every supported Postgres driver, including postgres-js, which reports them differently. Several statements are atomic only inside a transaction the caller opened. Two rows with one conflict target are refused before anything is sent. Refusals are `SetBasedError`, recognized with `isSetBasedError`. SQLite and D1 are not supported.
- ca0b6bf: Add `@openprim/db/testing`, test helpers that catch N+1 queries. `expectQueriesIndependentOf(counter, { sizes?, seed, run })` runs an operation with 1 and 10 rows (or your sizes) and rejects when the number of queries differs, naming both counts and the statement that repeated. `expectQueryBudget(counter, max, work)` rejects above a maximum, and `countQueries(counter, work)` returns the result, the count and the statement texts. Both expectations also reject when no query was counted, so a counter that is not attached cannot pass. Reports never hold bound parameter values, and no test runner is required.
  
  Every client factory (`neon-http`, `neon-serverless`, `postgres-js`, `pglite`, `node-pg` and `sqlite/d1`) now accepts Drizzle's `logger`; pass it a counter from `createQueryCounter()`. The D1 and Neon HTTP clients report a batch to the logger as one query.

### Patch Changes

- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/util@0.3.0

## 0.2.0

### Minor Changes

- d5c8c03: `addMenuItem`, `moveMenuItem`, `reorderMenuItems`, `removeMenuItem`, and `deleteMenu` share a per-menu advisory lock when given an interactive PostgreSQL handle. They validate and write in one transaction with PostgreSQL's Read Committed isolation. If called inside a transaction, the enclosing transaction controls isolation and holds the lock until it ends. Await successive menu edits within the same enclosing transaction in order. Query-only drivers such as Neon HTTP retain ordered statement-by-statement writes.

  `@openprim/db/locking` exports `supportsPostgresTransactions`, which distinguishes interactive PostgreSQL handles from query-only handles, including Neon HTTP's runtime transaction stub.

### Patch Changes

- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.
- Updated dependencies [c4abba1]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.8.0

#### Minor Changes

- 44d1826: Add an optional original-deadline operation guard to the owned Neon serverless adapter, preserving existing native settlement and legacy construction contracts.

### 0.7.0

#### Minor Changes

- 0f39d07: Add an opt-in owned Neon terminate capability that seals native admission and distinguishes actual SDK/transport settlement from unsupported cleanup.
- 9dd4758: Add caller-owned HTTP fetch options and opt-in validated Neon WebSocket timeouts with owned transaction checkout, confirmed client settlement and idempotent pool cleanup. Preserve transaction identity and outcome uncertainty on timeout or lost response.

### 0.6.1

#### Patch Changes

- Updated dependencies [d265c67]
  - `util` (0.6.0)

### 0.6.0

#### Minor Changes

- 04866bc: Add an opt-in native node-postgres pool adapter with typed authentic transaction callbacks and preserved concrete query results.

### 0.5.1

#### Patch Changes

- Updated dependencies [ef125bd]
  - `util` (0.5.0)

### 0.5.0

#### Minor Changes

- f498d41: Add host-composable D1 prepared contributions for every staged content and fields import phase, pure post-publish corpus predictors, guarded optimistic-write assertions, and corrected parameterized D1 batch preparation.

### 0.4.0

#### Minor Changes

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

#### Patch Changes

- Updated dependencies [fd62ea1]
  - `util` (0.4.0)

### 0.3.0

#### Minor Changes

- df32439: D1 client satisfies the `execute()` contract. `SQLiteQuerier` now declares `execute(query)`, and `createD1Client` maps it to drizzle's `.all()` so raw statements return their `RETURNING` rows instead of D1's row-less `{ success, meta }` envelope.

### 0.2.2

#### Patch Changes

- Updated dependencies [a708afa]
  - `util` (0.3.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [7d474ec]
  - `util` (0.2.0)

### 0.2.0

#### Minor Changes

- f895518: Add per-module health probes (Wave-2 CMS capability extensions): `db/health` and `cache/health`, each a `healthCheck` factory returning a `HealthCheck` (from `util/health`). `db` runs a `SELECT 1` round-trip + latency over any `Querier`; `cache` runs a set→get→del probe-key over any `CacheBackend` with a short TTL so a failed cleanup self-expires. Both NEVER throw (availability floor → `status:'down'`) and scrub a failure `detail` to a generic string (info-disclosure floor — the raw driver/backend error, which may carry a DSN/credentials, is never surfaced). `/health` is a subpath so the type-only `db` root stays import-light. mail/jobs/uploads deliberately ship no probe (no module-ownable no-op seam) — the host composes those inline against the same public `HealthCheck` interface.

#### Patch Changes

- Updated dependencies [c80eaad]
- Updated dependencies [324de71]
  - `util` (0.1.0)

### 0.1.0

#### Minor Changes

- 8f09581: Adapters return driver-concrete types so `execute<T>` row typing flows; core agnostic vocabulary unchanged.

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
