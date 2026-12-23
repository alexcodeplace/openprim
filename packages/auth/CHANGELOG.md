# @openprim/auth

## 0.4.0

### Minor Changes

- 62793f9: Installing `@openprim/auth` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/api-keys`, `/oauth-provider`, `/engine-custom`, `/email-ownership`, `/engine-better-auth` or `/oidc-provider-better-auth`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.
  
  Without an active transaction, `provisionPostgres` of `/email-ownership` throws its own copy of `TransactionCapabilityError`. Recognize it with `isTransactionCapabilityError(error)` or `error.code === 'transaction-capability'`, because `instanceof` with the class from `@openprim/db` is now false.

## 0.3.2

### Patch Changes

- Updated dependencies [d220c4b]
- Updated dependencies [f1ed793]
- Updated dependencies [4ccf8b4]
- Updated dependencies [387be4e]
- Updated dependencies [fe3045e]
  - @openprim/mail@0.3.0
  - @openprim/db@0.3.3

## 0.3.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c826ae4: Rewrite the description with the words people search npm for.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2
  - @openprim/mail@0.2.4
  - @openprim/util@0.4.2

## 0.3.0

### Minor Changes

- Security fixes for logins, sessions and tokens.
  
  - **Custom engine:** a refresh token that was replaced is recognised after any number of rotations, and its use ends every session of the user. Disabled users cannot refresh. `signOut(sessionId, refreshToken)` also ends the session the refresh token belongs to. Keep an old JWT secret in `jwtSecrets` for 30 days when you rotate it.
  - Run `userSessionsIndexesSql()` on an existing PostgreSQL database, one statement at a time.
  - **Better Auth:** resetting or changing a password ends every session and, with the OIDC provider, every token of connected clients. `signOut` ends the access tokens of that session. `signIn` returns a `refreshToken` that `refresh` accepts.
  - `secret` and `baseURL` are required, and so is `provider.clientPrivileges` with the OIDC provider. If you relied on the default URL, moving to https renames the session cookie, so users sign in again.
  - Deleting an OIDC client or a user deletes its tokens and consents. Run `betterAuthOidcMigrations` again, or generate a migration if you use the Drizzle schema.
  - **OIDC client:** `startAuthorization` also returns `browserBinding`. Store it in an HttpOnly, Secure, SameSite=Lax cookie named `browserBindingCookie(authorizationUrl)` and pass the cookie to `finishAuthorization(callbackUrl, cookie)`; the README shows both steps. The native client is unchanged.
  - **Codes by email:** `OtpStore` has `chargeAttempt` and `consume` instead of `delete`; the README has the SQL. Addresses are trimmed and lowercased.
  - **API keys:** new `revokeApiKey`, `revokeApiKeysForOwner` and the `isOwnerActive` option of `verifyApiKey`.
  - **OAuth provider:** redirect addresses must use https, http on this machine, or an app scheme such as `com.example.app:/callback`.

## 0.2.2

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
  - @openprim/mail@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/db@0.3.0
  - @openprim/util@0.3.0
  - @openprim/mail@0.2.1

## 0.2.0

### Minor Changes

- 1a8e0c5: Make custom-engine sign-in check account state while issuing the session. A confirmed refresh-token replay now revokes all sessions for the account and advances its session version atomically. Direct callers of `rotateRefreshToken` must pass a transactional PostgreSQL adapter or an existing transaction at `READ COMMITTED`.
- 25ae393: `createCustomEngine` accepts an optional `passwordHasher` with `hash` and `verify` methods. The engine initializes its verification sentinel before looking up an account on the first sign-in. Supply the existing `pepper` binding alongside the port to verify and upgrade built-in hashes on successful sign-in. Both verifiers run on every attempt during that migration. The Auth README explains how to finish the migration and remove the old pepper binding.

### Patch Changes

- 27e6691: Restore guarded session issuance for existing D1 integrations while preserving the PostgreSQL account lock and shared credential checks.
- 11b440b: Revoke account sessions atomically on D1 after a refresh token replay while preserving the PostgreSQL transaction and shared refresh policy.
- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.
- Updated dependencies [c4abba1]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0
  - @openprim/mail@0.2.0
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.11.1

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.11.0

#### Minor Changes

- 426aad4: Add an explicit native public OIDC client using maintained PKCE and signature verification, literal loopback callback binding, and no embedded client secret. Preserve confidential server-client behavior.

### 0.10.0

#### Minor Changes

- 18203fd: Expose the maintained Better Auth disableImplicitLinking option so hosts can require authenticated explicit provider linking while preserving the existing verified same-email default.
- 18203fd: Add optional maintained Better Auth OIDC provider and openid-client relying-party adapters, with exact issuer/client/redirect binding, signed ID tokens and an atomic single-use login-state store. Preserve the existing Better Auth credential and session implementation and add its provider schema without changing existing engine configuration.

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.9.0

#### Minor Changes

- b9e6de9: Add optional disableSettingJwtHeader to the Better Auth engine configuration, defaulting to false. Suppress only automatic session JWT headers when enabled; preserve cookie authentication, the JWT plugin, explicit token/JWKS endpoints and 30-day token expiry.

### 0.8.0

#### Minor Changes

- d8dc966: Add native administrator reactivation for existing users without restoring old sessions or service credentials.

#### Patch Changes

- Updated dependencies [d265c67]
  - `util` (0.6.0)
  - `db` (0.6.1)

### 0.7.0

#### Minor Changes

- 5f61547: Allow the custom auth engine to compose with an authentic caller-owned PostgreSQL transaction without changing native account or session algorithms.

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.6.2

#### Patch Changes

- Updated dependencies [ef125bd]
  - `util` (0.5.0)
  - `db` (0.5.1)

### 0.6.1

#### Patch Changes

- 50d9053: Align the Better Auth Drizzle schema with Better Auth 1.7.3+ so email/password account creation works with current Better Auth releases. The user adapter now exposes the expected `image` field while preserving the existing `avatar_url` database column, and the transient 1.7.0-1.7.2 `account.issuer` requirement is removed. The runtime also handles Better Auth's `__Secure-` session-cookie prefix for HTTPS base URLs so production sign-in can establish and verify sessions.

### 0.6.0

#### Minor Changes

- a437c52: Add application integration support for Better Auth GitHub/runtime/password-reset/email-verification host wiring, a Worker-safe SendGrid mail adapter, host-supplied translation fallback chains with successful-model provenance, recipient-specific RFC 8058 unsubscribe URLs, and a republish of the current uploads package surface including the R2 storage adapter.

#### Patch Changes

- Updated dependencies [a437c52]
  - `mail` (0.2.0)

### 0.5.1

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.5.0

#### Minor Changes

- 801cad3: Modernize package-facing compatibility for the Node 26 toolchain. Better Auth 1.7 requires the exported account schema to add `issuer`, enforce `(issuer, accountId)` uniqueness, and add JWKS metadata columns (`expiresAt`, `alg`, `crv`); existing Better Auth engine databases must apply the corresponding schema migration. React-facing packages now use React 19 element types, locale persistence remains usable when browser storage is unavailable, and the rich-text editor uses the Tiptap 3 editor and `setContent` APIs.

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
- Updated dependencies [fd62ea1]
- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
  - `util` (0.4.0)
  - `db` (0.4.0)
  - `mail` (0.1.1)

### 0.4.2

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.4.1

#### Patch Changes

- 6d809c8: Expose the immutable API key ID from verification results.

### 0.4.0

#### Minor Changes

- 541e5a3: Close authorization-code injection and a PKCE timing oracle in `oauth-provider`.

  `exchangeToken` now re-validates the request's `redirectUri` against the value
  persisted on the authorization code (RFC 6749 §4.1.3) and throws
  `OAuthRedirectUriMismatchError` on a mismatch. PKCE challenge comparison uses
  `timingSafeEqual` instead of `===`.

  Breaking: `redirectUri` is a required field of `ExchangeTokenInput`.

### 0.3.0

#### Minor Changes

- 76bb92b: Bind OAuth authorization codes to an immutable subject and tenant principal.

  Breaking: `authorize` requires an `OAuthAuthorizationPrincipal` third argument,
  `exchangeToken` requires a `TransactionalDatabase` and returns
  `{ token, authorizationPrincipal }` instead of the flat token result.

### 0.2.3

#### Patch Changes

- Updated dependencies [a708afa]
  - `util` (0.3.0)
  - `db` (0.2.2)

### 0.2.2

#### Patch Changes

- Updated dependencies [7d474ec]
  - `util` (0.2.0)
  - `db` (0.2.1)

### 0.2.1

#### Patch Changes

- 5fd0d27: Add the `./api-keys` subpath for issuing and verifying scoped hashed API keys.
- e718a57: Add the `oauth-provider` subpath with PKCE S256 authorization-code helpers, client registration, and module-owned OAuth tables.

### 0.2.0

#### Minor Changes

- 235a365: Add `UserAdminEngine` (`listUsers`, `setUserRoles`, `disableUser`), `auth_users.status` column with migration DDL, and live-role resolution in `verifySession` (roles read from DB, not JWT claims).

### 0.1.0

#### Minor Changes

- 5373160: Add opaque service-token (PAT) capability to `engine-custom` for non-interactive callers (AI agent / MCP / CI). DB-backed, hash-only storage, fail-closed resolve, live roles, per-token revocation that is intentionally NOT coupled to `sessionVersion`.

  New exports: `issueServiceToken`, `resolveServiceToken`, `revokeServiceToken`, `revokeServiceTokensForUser`, and the `serviceTokens` table (also added to `customAuthSchema`). Additive only — no existing signature changes.

#### Patch Changes

- Updated dependencies [f895518]
- Updated dependencies [c80eaad]
- Updated dependencies [324de71]
  - `db` (0.2.0)
  - `util` (0.1.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [0170476]
  - `mail` (0.1.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `db` (0.0.1)
  - `mail` (0.0.1)
  - `util` (0.0.1)
