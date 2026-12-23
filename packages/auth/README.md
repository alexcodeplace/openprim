# @openprim/auth

More on the package page: [openprim.net/packages/auth](https://openprim.net/packages/auth)

Use the core contracts and the explicit adapter subpaths described by the package export
map. Applications authorize administrator operations; native engines own credential and
session state. Do not store or compare credentials in presentation code.

## What to install

The core, `/otp-email` and `/oidc-client` work without a database. `/oidc-client` needs `openid-client`.
These entries keep their data in your database through Drizzle, so your project needs `drizzle-orm` too. All but `/api-keys`
also take a client of `@openprim/db`, because they need its transactions:

| Import | Install |
| --- | --- |
| `@openprim/auth/api-keys` | `npm install drizzle-orm` |
| `@openprim/auth/oauth-provider` | `npm install drizzle-orm @openprim/db` |
| `@openprim/auth/engine-custom` | `npm install drizzle-orm @openprim/db` |
| `@openprim/auth/email-ownership` | `npm install drizzle-orm @openprim/db` |
| `@openprim/auth/engine-better-auth` | `npm install drizzle-orm @openprim/db better-auth` |
| `@openprim/auth/oidc-provider-better-auth` | `npm install drizzle-orm @openprim/db better-auth@1.7.4 @better-auth/oauth-provider@1.7.4 @better-auth/core@1.7.4` |

## Custom engine database

`rotateRefreshToken` requires an interactive PostgreSQL transaction. Pass a transactional
adapter such as `@openprim/db/postgres/neon-serverless`, or pass an existing transaction
running at `READ COMMITTED`. A query-only adapter such as `@openprim/db/postgres/neon-http`
cannot be used with this helper. The custom engine already requires a transactional adapter.
Replay revocation takes a fresh snapshot after locking the account so it can include sessions
committed while it waited. If a caller's transaction uses a different isolation level, replay
revocation fails with `RefreshTransactionIsolationError` and code
`AUTH_REFRESH_TRANSACTION_ISOLATION`.

Existing D1 integrations issue sessions through a single guarded SQLite insert and handle replay
revocation in one native binding batch. The batch rechecks the active session and advances the account
version together with all session revocations. Password reset and account activation still require
their documented PostgreSQL transaction.

## Signing in through an identity provider

`startAuthorization` of `createOidcClient` returns `authorizationUrl` and `browserBinding`. Keep `browserBinding` in a cookie, so
that only the browser that started a login can finish it:

```ts
const { authorizationUrl, browserBinding } = await client.startAuthorization()
setCookie(browserBindingCookie(authorizationUrl), browserBinding, {
  httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 300,
})

// In the callback:
const name = browserBindingCookie(callbackUrl)
const { identity } = await client.finishAuthorization(callbackUrl, getCookie(name))
deleteCookie(name, { secure: true, path: '/' })
```

The name starts with `__Host-`, which needs `Path=/` and no `Domain`. Each login has a name of its own, so two tabs do not
disturb each other.

## What a password reset ends

With Better Auth, resetting or changing a password ends every session of the user and, with the OIDC provider, every token
of connected clients. The browser that changed the password gets a new session.

A JWT from `/token` or the `set-auth-jwt` header is not a session. A service that only checks its signature accepts it until
it expires, 15 minutes after it was made. `jwtExpiresInSeconds` changes that:

| What the service does | A JWT works after a reset or a sign-out | Cost |
| --- | --- | --- |
| Checks the signature | For up to `jwtExpiresInSeconds`, 900 by default | No request |
| Asks `/get-session` with the session cookie | Not at all | One request and its database read, each time |

The session itself lasts as long as before, so a client with a session gets its next JWT from `/token` without a new sign-in.

## Limit the attempts to sign in

Both engines take a `rateLimit` function. `signIn` asks it before it looks at the password, and throws `RateLimitedError` when the
answer is no:

```ts
const engine = createBetterAuthEngine({
  db, secret, baseURL,
  rateLimit: async (scope, email) => ({ allowed: await limiter.take(`${scope}:${email}`) }),
})
```

Without it, `signIn` takes any number of attempts. The limiter that Better Auth has of its own counts only the requests that go
through `handler`. Count by visitor in your route as well, because the engine does not know the address of the visitor.

## When the session can not be checked

`getSession` returns null for a visitor who is not signed in. When the engine fails, for example because the database does not
answer, it throws `SessionCheckError`, which `isSessionCheckError` recognizes. Answer it with a 503 and keep the cookies: the
visitor is still signed in when the database is back. The message never says what went wrong. `cause` does, so log it and
don't show it.

In an engine of your own, `verifySession` returns null for a token that is wrong or has ended, and throws only when it could
not find out.

## API keys

`revokeApiKey(db, { id, owner })` ends one key, `revokeApiKeysForOwner(db, owner)` all of an account. The custom engine does
not know which keys belong to a user, so call the second one next to `disableUser`, or pass `isOwnerActive` to
`verifyApiKey`.

## Indexes for sessions

Run `userSessionsIndexesSql()` once on an existing PostgreSQL database, one statement at a time. On a large table, create the
same indexes with `CREATE INDEX CONCURRENTLY` instead, which does not hold up sign-ins.

## Codes by email

`createOtpEmail` from `@openprim/auth/otp-email` needs a store with four operations. `chargeAttempt` and `consume`
must each be a single atomic statement, and must report whether they changed a row:

```sql
-- chargeAttempt(key, codeHash, maxAttempts)
UPDATE otp_codes SET attempts = attempts + 1 WHERE key = $1 AND code_hash = $2 AND attempts < $3;
-- consume(key, codeHash)
DELETE FROM otp_codes WHERE key = $1 AND code_hash = $2;
```

This keeps the attempt limit exact when guesses arrive at the same moment, and lets a code work once. A new code comes
with a full set of attempts, so supply `rateLimit` to bound how many codes an address can request.

## Custom password hashing

Supply `passwordHasher` to `createCustomEngine` to use a host-managed password hasher.
It implements `hash(password)` and `verify(password, stored)`.
`verify` returns `{ ok, rehashNeeded }`. A successful result with `rehashNeeded: true`
requests an upgrade through `hash`. The upgrade writes only if the stored hash still
matches the one that was verified.

After rate limiting and before looking up the account, the first sign-in creates a
sentinel using `hash` and a random password. Concurrent attempts share initialization
and the next attempt retries a failed initialization. Unknown, disabled and passwordless
accounts run the verifier against the sentinel and return `bad_credentials`. A wrong
password or a rejected verifier also returns `bad_credentials`.
Hashing failures surface as `PasswordHasherError` with code `AUTH_PASSWORD_HASH_FAILED`.
Use `isPasswordHasherError` to recognize that error across package instances.

### Migrate built-in hashes

1. Supply the new port and the existing `pepper` binding to the engine. Keep all pepper
   secrets needed by stored hashes, including hashes for disabled accounts. Complete
   deployment across sign-in and password-writing instances before resuming those
   operations so every instance can verify both formats.
2. Every sign-in in this configuration runs the port verifier and the built-in verifier.
   Each receives either the matching stored hash or its sentinel. This runs both
   password checks regardless of the account state or hash format. Comparable timing
   depends on each verifier performing the full check at compatible work factors for
   stored hashes and sentinels. The port must emit a format distinct from
   `pbkdf2sha512-pep$` and keep existing port-managed hashes verifiable. Set the
   port's work factor and pepper policy for your deployment.
3. Successful sign-in with a built-in hash upgrades it through the port. A password
   change or reset writes the new format and retains the engine's session revocation.
   Check for remaining built-in hashes before removing `pepper`. This query uses the
   default `auth_users` table. Substitute your table name if you use a custom schema.

   ```sql
   SELECT count(*) FROM auth_users WHERE password_hash LIKE 'pbkdf2sha512-pep$%';
   ```

4. Resolve remaining hashes through successful sign-in or the host's authenticated
   password-reset flow. Remove `pepper` once the count reaches zero. The engine then
   runs just the port verifier. Deployments using only port-managed hashes can start
   with `passwordHasher` alone.

## Re-enable an existing user

The custom engine implements `UserAdminEngine.enableUser(userId)`. A disabled identity is
reactivated in one transaction only after its existing sessions and service tokens are
revoked and its native session version advances. Email, roles and password hash stay the
same. The user must sign in again using its existing password; old credentials never revive.
Calling it on an already-active identity is a no-op and does not revoke a fresh session.

The host must verify the actual administrator and permitted target before calling the
engine, and may supply its authentic caller-owned transaction for atomic application audit.
A caller transaction rollback includes the user transition. A retained expired transaction
capability still fails as the native database capability error. Other activation failures use
`UserActivationError` and `isUserActivationError` from core or the custom-engine entrypoint;
messages contain only the typed code, never a user identifier or backend diagnostic.


## Better Auth automatic session JWT headers

`BetterAuthEngineConfig.disableSettingJwtHeader?: boolean` defaults to `false`.
Set it to `true` for a cookie-only runtime that does not need automatic `set-auth-jwt`
headers on `/get-session`. The JWT plugin remains enabled with the expiry in `jwtExpiresInSeconds`;
authenticated `/token` and public `/jwks` retain their existing behavior. This setting is
available through both `createBetterAuthRuntime` and `createBetterAuthEngine`.

The engine's cookie login, session verification, refresh and session-row revocation
do not consume that automatic header. Suppression can isolate these cookie flows
from an incompatible retained encrypted signing key, but does not repair that key:
explicit token issuance still fails closed. No key rotation, encryption change,
password reset or authentication fallback occurs. Diagnose live key/secret
compatibility separately before adopting this option; synthetic reproduction is
not proof of a live deployment's cause.
