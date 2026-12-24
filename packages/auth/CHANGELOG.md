# @openprim/auth

## 0.5.0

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
- 44933dc: The custom engine and API keys take a D1 client as it is, without a cast. `pushSchema(db)` creates their tables there, adds what older ones lack and can run again, so an app no longer copies the SQL. For migration files there are `customAuthD1Sql()` and `apiKeysD1Sql()`.
  
  If you made the session tables on D1 yourself, call `pushSchema(db)` once: it adds the three indexes without which every renewal of a session reads the whole table.
- de82835: Codes by email come with their table. Pass `store: dbOtpStore(db, { secret })` from `@openprim/auth/otp-email/db` to `createOtpEmail`, and create the table `auth_otp_codes` with `pushSchema(db)`. It runs on Postgres and on D1. A code that nobody used is deleted a day after it ended.
  
  The table keeps an HMAC of each code, made with your `secret` of at least 32 characters. A store of your own works as before. Give it `hashOtp(key, code)` to do the same there.
  
  With `errorResponse` from `@openprim/util/errors`, a wrong address is answered with `OTP_EMAIL_INVALID` (422), and your `rateLimit` with `RATE_LIMITED` (429).
- 62556e9: `engine.endSessions(userId)` ends all sessions and tokens of a user, on all devices, with the custom engine and with Better Auth. A password reset, a new password and `disableUser` use it.
  
  Signed tokens of Better Auth are the exception, because a service can check them without asking you. They work until they run out: a JWT for 15 minutes, an access token for a `resource` for 1 hour, and an ID token for 10 hours. The README says how to change these times.
  
  - **With `createCustomEngine`, `setPassword` now ends the service tokens of the user, too.** Scripts that use one need a new token afterwards. If somebody only changes the password as a routine, pass `setPassword(userId, password, { keepTokens: true })`. Leave it out for a reset.
  - `setPassword` needs the table `service_tokens` for that, as `disableUser` did before. If you never made it, call `pushSchema(db)` from `@openprim/auth/engine-custom`.
  - Both engines take `endTokens`, a function that ends what they do not know. If you use `/oauth-provider` or `/api-keys`, call `revokeTokensForSubject` and `revokeApiKeysForOwner` in it.
  - `revokeTokensForSubject(db, subjectId)` from `/oauth-provider` is new. It ends every token of a subject and every code that is not redeemed yet.
  - `setPassword` and `disableUser` of the custom engine change everything in one step or nothing, and `setPassword` works on D1. For an ID that nobody has, `setPassword` throws `UserNotFoundError`.
- 99867f1: `dbLinks(db)` from `@openprim/auth/links` makes links that work once, for an invite, a new password or a confirmed address:
  
  - `issue` gives you the secret for the address in your email, and a newer link ends the one before. `use` says whose link it was, once. `works` checks a link without using it up, and `end` ends all links of a user.
  - The table `auth_links` keeps a hash and not the secret. Create it with `pushSchema(db)`, or export `authLinks` from your schema file for Drizzle Kit.
  - It runs on Postgres and on D1. The email and the page stay yours.
- 84a5aea: The custom engine manages users without code of your own:
  
  - `getUser({ id })` or `getUser({ email })` finds one user, and `listUsers` takes `role` and `status`.
  - `createUser` works without a password, for an invite, and `startSession(userId)` signs somebody in without one.
  - `setUserRoles` and `disableUser` take `{ keepOne: 'admin' }`. The last active user with that role keeps it, also when two administrators remove each other at the same moment. The call then throws `LastOfRoleError`.
  - `createUser` throws `EmailTakenError` for an address that is taken. **If you look for the database error 23505 there, look for `isEmailTakenError(error)` instead.** A transaction around the call can go on after it. `errorResponse` answers it with a 500, so that strangers don't learn who has an account. Catch it on your page for administrators.
  - With a `passwordHasher` of your own, an engine for every request costs no extra hash per sign-in. Make the hasher object once, outside the request.
  - `setPassword`, `setUserRoles`, `disableUser` and `enableUser` work on D1.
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

### Patch Changes

- 0df6dea: Update these four together if your app has more than one of them.
  
  Your `headers` and `tags` reach every provider now, or `mail.send()` refuses the message before it sends anything:
  
  - Amazon SES gets your `headers`, such as `List-Unsubscribe`. It takes 15 at most, in plain ASCII, and none that it sets itself.
  - Postmark gets your `tags` as metadata: up to 10, with 20 characters in a name and 80 in a value. Brevo gets them as tags. SendGrid refuses more than 10, where the rest used to be left out.
  - Brevo gets the names of recipients apart from their addresses, up to 70 characters each.
  - A header or tag that is `undefined` is left out, and `null` is refused.
  
  An email that went out without its headers or tags before can be refused now. Check the limits above if you send through Amazon SES, Postmark, Brevo or SendGrid.
  
  Brevo gets the `idempotencyKey` where it reads it, as a UUID made from yours. Before, a second try sent the email again. Now Brevo sends nothing for a key it has had in the last 30 minutes, and `mail.send()` returns `duplicate: true`: Brevo has seen the key, which doesn't say if the first email went out. After 30 minutes a second try can send the email twice. Amazon SES, Postmark and SendGrid have no such key, and it is still left out there.
  
  `error.message` has no addresses and none of the provider's words anymore, in `@openprim/marketing/brevo` too. The words are in `error.cause`, so log the message and not the whole error. `error.status` has the status of the provider's answer, which is `error.cause.status` in `@openprim/marketing/brevo`. An invalid address is named by its place, as in `invalid address in to[1]`. If your code reads `error.message` to tell errors apart, use the status or `error.cause`. Too many requests are `retryable` at every provider.
  
  A campaign goes on after an address that is refused, and lists it in `refused` with the code `not-accepted`. Before, everybody after it got nothing. People whose email Brevo or Resend has had already are in the new list `unconfirmed`. Somebody who is on two lists gets one email. Unsubscribe links with letters such as Hebrew ones are encoded, and one that is too long or doesn't start with `https://` stops the campaign before the first email.
  
  The email channel of `@openprim/notifications` recognizes a refused message when your app has two copies of `@openprim/mail`, and doesn't try it again. An email that Brevo has had already has the status `deduped`.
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
- Updated dependencies [5e8f440]
- Updated dependencies [0df6dea]
- Updated dependencies [b725a60]
- Updated dependencies [711cdc6]
- Updated dependencies [6aa3ecf]
- Updated dependencies [4a081aa]
- Updated dependencies [55e818d]
- Updated dependencies [37b7830]
  - @openprim/util@0.5.0
  - @openprim/mail@0.4.0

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
