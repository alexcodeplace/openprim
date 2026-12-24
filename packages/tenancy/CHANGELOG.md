# @openprim/tenancy

## 0.3.0

### Minor Changes

- 4a081aa: `@openprim/notifications`: `notify` can send two equal events that arrive at the same moment once.
  
  - **Add `claim` and `release` to your `DedupStore` for that.** `claim` reserves an event before it is sent, and `release` gives it back when the send fails. The README has a store for Postgres that you can copy. A store with `seen` and `mark` alone works as before.
  - With `claim`, the second call gets `status: 'failed'` with `code: 'in_progress'` and `retryable: true` while the first one is sending. Another try gets `deduped`, or sends the event if the first call failed.
  - An event that went out is reported as `sent`, also when `mark` fails afterwards. You find a warning in the log then, without the recipient.
  
  `@openprim/tenancy`:
  
  - Whoever creates a team with `createMemoryTenancyStore` is its first member, with the role `owner`, and gets what that role allows. If you add the owner yourself, that still works and sets the role. If your roles have another name for it, pass `{ ownerRole: 'OWNER' }`. A test that counts the members of a new team finds one more.
  - `createTenant` throws for an empty `ownerId`, in that store and in `dbTenants`.
  - If you wrote a `TenancyStore` of your own, let `createTenant` save the owner as an active member and refuse an empty `ownerId`, and put a unique index on the slug.
  
  `@openprim/util`: `outboundFetch` has a new error code, `invalid_request`, for an address or a header that can not be sent. It is not retryable and has no `cause`. If you list all codes, add it. `readBoundedBytes` always rejects with `canceled` when its signal is aborted. The README says which addresses `outboundFetch` is for.
  
  `@openprim/ai` and `@openprim/mail`: the Google and Resend adapters don't call a request that can not be sent temporary, so it is not tried again.
- b30196f: Every package that keeps tables in Postgres can create them now, as the shop packages do:
  
  ```ts
  import { pushSchema } from '@openprim/audit'
  
  await pushSchema(db) // creates what is missing, and can run again
  ```
  
  | Import | Tables |
  | --- | --- |
  | `@openprim/affiliate` | links, referrals, entries, enrollments, payouts, transfers, fraud events |
  | `@openprim/audit` | `audit_log` |
  | `@openprim/auth/engine-custom` | `auth_users`, `user_sessions`, `service_tokens` |
  | `@openprim/auth/api-keys` | `api_keys` |
  | `@openprim/auth/oauth-provider` | `oauth_clients`, `oauth_codes`, `oauth_tokens` |
  | `@openprim/auth/engine-better-auth` | `platform_accounts`, `session`, `account`, `verification`, `jwks` |
  | `@openprim/auth/oidc-provider-better-auth` | the ones of the engine, and the seven for `oauth_…` |
  | `@openprim/entitlements` | `entitlements`, `entitlement_tier_grants` |
  | `@openprim/helpdesk` | `support_messages`, `support_state_transitions`, `support_attachments`, `sla_policies` |
  | `@openprim/jobs/db-poll`, `@openprim/jobs/outbox` | `jobs`, `outbox` |
  | `@openprim/ledger`, `@openprim/ledger/vesting` | `ledger_entries`, `wallet_balances`, `ledger_entry_vesting`, `wallet_vesting` |
  | `@openprim/menus` | `menus`, `menu_items` |
  | `@openprim/notifications/inbox` | `notifications` |
  | `@openprim/record-store/querier` | `record_store` |
  | `@openprim/tenancy/rbac-triad` | `tenancy_roles`, `tenancy_permissions`, `tenancy_role_permissions` |
  
  Several servers can call it at the same moment. It stops with an error before it changes anything in an `auth_users` or `oauth_codes` table that isn't ours.
  
  With Drizzle Kit you don't need it. The functions that return SQL text stay.
- 4ff4b5f: An invited member can be let in now, and a frozen one back in:
  
  ```ts
  await teams.approveMember(teamId, userId)
  await teams.unfreezeMember(teamId, userId)
  ```
  
  - `approveMember` never brings back somebody who is frozen: it throws `MembershipFrozenError`.
  - `unfreezeMember` gives back the status from before. Whoever was only invited still has to be approved.
  - Both work with `dbTenants` and `createMemoryTenancyStore`. If you wrote a `TenancyStore` of your own, add `activateMember` to it, and let `freezeMember` save the status from before. Without `activateMember`, both calls throw, and everything else works as before.
  - `createMemoryTenancyStore` keeps the last active owner now, as `dbTenants` does: removing or freezing them, or giving them another role, throws `LastOwnerError`.
  - These calls don't check who makes them. The README shows a check for all of them.
- df93f45: `teams.can(teamId, userId, 'projects:read')` answers whether somebody may do one thing in a team. The team comes first, as in the calls that change members. `resolveCapabilities` still gives you the whole list.
- 83ec6b3: Teams and their members can live in your Postgres now, without a store of your own:
  
  ```ts
  import { createTenancy } from '@openprim/tenancy'
  import { dbTenants } from '@openprim/tenancy/store-db'
  
  const teams = createTenancy({ store: dbTenants(db), roles: { owner: ['projects:write'], viewer: ['projects:read'] } })
  ```
  
  - The path has the tables too: call `pushSchema(db)`, or export `tenants` and `members` from your schema file for Drizzle Kit. They are called `tenancy_tenants` and `tenancy_members`.
  - Whoever creates a team is its first member. A slug that is taken throws `SlugTakenError`, and adding somebody twice throws `AlreadyMemberError`. The last active owner can't be removed, frozen or given another role: that throws `LastOwnerError`.
  - `createTenancy` takes your roles as a plain object in `roles`. `rbac` works as before.
  - A role with a name that every object has, such as `constructor`, gives no permissions. `createFlatRbac` threw a `TypeError` for it.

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
