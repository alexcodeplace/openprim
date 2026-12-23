# @openprim/auth

More on the package page: [openprim.net/packages/auth](https://openprim.net/packages/auth)

Use the core contracts and the explicit adapter subpaths described by the package export
map. Applications authorize administrator operations; native engines own credential and
session state. Do not store or compare credentials in presentation code.

## What to install

The core, `/otp-email` and `/oidc-client` work without a database. `/oidc-client` needs `openid-client`.
These entries keep their data in your database through Drizzle, so your project needs `drizzle-orm` too. All but the first three
also take a client of `@openprim/db`, because they need its transactions:

| Import | Install |
| --- | --- |
| `@openprim/auth/api-keys`, `/links`, `/otp-email/db` | `npm install drizzle-orm` |
| `@openprim/auth/oauth-provider` | `npm install drizzle-orm @openprim/db` |
| `@openprim/auth/engine-custom` | `npm install drizzle-orm @openprim/db` |
| `@openprim/auth/email-ownership` | `npm install drizzle-orm @openprim/db` |
| `@openprim/auth/engine-better-auth` | `npm install drizzle-orm @openprim/db better-auth` |
| `@openprim/auth/oidc-provider-better-auth` | `npm install drizzle-orm @openprim/db better-auth@1.7.4 @better-auth/oauth-provider@1.7.4 @better-auth/core@1.7.4` |

`pushSchema(db)` from each of these entries creates its tables, once. With Drizzle Kit, export the tables from your schema file
instead. The exception is `/email-ownership`: run the SQL from `emailOwnershipCreationSql()`, on Postgres or D1.

## Custom engine database

`rotateRefreshToken` requires an interactive PostgreSQL transaction. Pass a transactional
adapter such as `@openprim/db/postgres/neon-serverless`, or pass an existing transaction
running at `READ COMMITTED`. A query-only adapter such as `@openprim/db/postgres/neon-http`
cannot be used with this helper. On Postgres, the custom engine needs a transactional adapter too.
Replay revocation takes a fresh snapshot after locking the account so it can include sessions
committed while it waited. If a caller's transaction uses a different isolation level, replay
revocation fails with `RefreshTransactionIsolationError` and code
`AUTH_REFRESH_TRANSACTION_ISOLATION`.

The engine and API keys also run on Cloudflare D1. Pass the client as it is:

```ts
import { createCustomEngine, customAuthSchema, pushSchema } from '@openprim/auth/engine-custom'
import { createD1Client } from '@openprim/db/sqlite/d1'

const db = createD1Client(env.DB, { schema: customAuthSchema })
await pushSchema(db) // creates the three tables and adds what older ones lack
const engine = createCustomEngine({ db, jwtSecrets, pepper })
```

D1 has no transactions, so the engine sends changes that belong together as one batch, which is saved as a whole or not at all. For
migration files, `customAuthD1Sql()` and `apiKeysD1Sql()` give you the statements.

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

## Sign a user out everywhere

`endSessions(userId)` ends all sessions and tokens of a user, on all devices. Both engines have it, and it also runs when the password
is reset or changed:

```ts
await engine.endSessions(userId)                       // an account that somebody else may have used
await engine.endSessions(userId, { keepTokens: true }) // a button "sign out everywhere"
```

| Ends | Custom engine | Better Auth |
| --- | --- | --- |
| Sessions on all devices | Yes | Yes |
| Tokens that work without a session | Service tokens | Refresh tokens and opaque access tokens of connected clients, with the OIDC provider |
| Tokens that the engine does not know | With `endTokens` | With `endTokens` |
| Also runs in | `setPassword`, `disableUser` | A password reset and a new password through `handler` |

`keepTokens` leaves the tokens of the last two kinds alone. `setPassword(userId, password, { keepTokens: true })` takes it too, for
somebody who only changes the password as a routine. Don't use it for a reset: whoever was in the account may have made a token.

If you use `/oauth-provider` or `/api-keys`, end their tokens in `endTokens`:

```ts
import { revokeApiKeysForOwner } from '@openprim/auth/api-keys'
import { revokeTokensForSubject } from '@openprim/auth/oauth-provider'

const engine = createCustomEngine({
  db, jwtSecrets, pepper,
  endTokens: async (db, userId) => {
    await revokeTokensForSubject(db, userId) // the subjectId that you gave to authorize()
    await revokeApiKeysForOwner(db, userId)
  },
})
```

The custom engine calls it in the same transaction, so everything ends or nothing does. With Better Auth and on D1, the sessions have
ended before it. If it throws there, call `endSessions` again.

With Better Auth, the browser that changed the password gets a new session.

Signed tokens can be checked without asking you, and then they work until they expire:

| Signed token | Works for | Changed by |
| --- | --- | --- |
| JWT from `/token` or the `set-auth-jwt` header | 15 minutes | `jwtExpiresInSeconds` |
| Access token of a connected client, when it asks for a `resource` | 1 hour | `provider.accessTokenExpiresIn` |
| ID token of a connected client | 10 hours | `provider.idTokenExpiresIn` |

A service that has to know whether the session still exists asks `/get-session` with the session cookie instead of checking the JWT.
That costs a request and a database read each time.

### Get the next JWT

The session lasts longer than a JWT, so a client gets the next one from `/token` without a new sign-in. `/token` answers 401 when
nobody is signed in, and also when the database does not answer. So after a 401, ask `/get-session` before you send anybody to the
sign-in page:

| `/get-session` answers | Meaning | What to do |
| --- | --- | --- |
| `null` or 401 | The visitor is signed out | Show the sign-in page |
| 500 | An outage | Leave the visitor where they are and try again later |

### End all JWTs at once

Delete the rows of the table `jwks`, for example to end JWTs that you gave out with a longer time. The next JWT makes a new key, and
nobody has to sign in again. A service that keeps the keys accepts the old JWTs until it loads `/jwks` again, so restart it or clear
that cache. Setting `expiresAt` is not enough, because an expired key stays in `/jwks` for 30 more days. With the OIDC provider, this
ends the signed tokens of connected clients, too.

## Limit the attempts to sign in

Both engines take a `rateLimit` function. It is asked before the password is looked at, with `auth.login` and the email in lower case.
When the answer is no, `signIn` throws `RateLimitedError`:

```ts
const engine = createBetterAuthEngine({
  db, secret, baseURL,
  rateLimit: async (scope, email) => ({ allowed: await limiter.take(`${scope}:${email}`) }),
})
```

With Better Auth, a sign-in that comes in through `handler` asks the same function and gets a 429. This covers sign-ins with a password.
For all requests to `handler`, sign-up and password reset included, Better Auth has a limiter of its own. It is on when `NODE_ENV` is
`production`, and counts in the memory of one process. On Workers or with several servers, limit these requests in your route with a
store that all of them share. Count by visitor there, because the engine does not know the address of the visitor.

## When the session can not be checked

`getSession` returns null for a visitor who is not signed in. When the engine fails, for example because the database does not
answer, it throws `SessionCheckError`, which `isSessionCheckError` recognizes. Answer it with a 503 and keep the cookies: the
visitor is still signed in when the database is back. The message never says what went wrong. `cause` does, so log it and
don't show it.

In an engine of your own, `verifySession` returns null for a token that is wrong or has ended, and throws only when it could
not find out.

## API keys

`revokeApiKey(db, { id, owner })` ends one key, `revokeApiKeysForOwner(db, owner)` all of an account. The engines do not know which
keys belong to a user, so call the second one in `endTokens`, or pass `isOwnerActive` to `verifyApiKey`.

## Indexes for sessions

Run `userSessionsIndexesSql()` once on an existing PostgreSQL database, one statement at a time. On a large table, create the
same indexes with `CREATE INDEX CONCURRENTLY` instead, which does not hold up sign-ins.

## Links that work once

`dbLinks` makes the links for an invite, a new password or a confirmed address. The email and the page stay yours:

```ts
import { dbLinks, pushSchema } from '@openprim/auth/links'

await pushSchema(db) // creates the table, once
const links = dbLinks(db)

// Somebody forgot the password
const user = await engine.getUser({ email })
if (user) {
  const secret = await links.issue(db, { purpose: 'reset', userId: user.id, minutes: 30 })
  await sendResetEmail(user.email, `https://app.example.com/reset?secret=${secret}`)
}

// The page behind the link shows its form only for a link that works
if (await links.works({ purpose: 'reset', secret })) showForm()

// The form was sent
const userId = await links.use(db, { purpose: 'reset', secret }) // null: used before, too old or unknown
if (userId) await engine.setPassword(userId, password)
```

- **Answer the same whether the address exists or not,** or anybody can find out who has an account. Look the user up, make
  the link and send the email after the answer, for example with `ctx.waitUntil`, because the time it takes tells the same. Limit how
  often a link can be asked for, per address and per visitor.
- A user has one link per purpose. A new one ends the one before.
- A link knows the user and not the address it was sent to. To confirm an address, use the purpose `confirm:${email}` for `issue` and
  `use`, and put the address in the link too. Then mark it as confirmed only if the user still has this address.
- Pass a transaction instead of `db`, and the link counts as used only when your own change is saved. Make the engine for that transaction
  too, as below. An engine on `db` uses another connection, and the two can wait for each other forever.
- The table keeps a hash and not the secret. `links.end(db, userId)` ends every link of a user. Call it in `endTokens`, so that a new
  password also ends a link that is still open.
- It runs on Postgres and on D1. D1 has no transactions, so check the new password before you call `use`.

```ts
await db.transaction(async (tx) => {
  const userId = await links.use(tx, { purpose: 'reset', secret })
  if (userId) await createCustomEngine({ ...config, db: tx }).setPassword(userId, password)
})
```

## Codes by email

`createOtpEmail` from `@openprim/auth/otp-email` sends the codes and checks them. `dbOtpStore` keeps them in your Postgres or D1:

```ts
import { createOtpEmail } from '@openprim/auth/otp-email'
import { dbOtpStore, pushSchema } from '@openprim/auth/otp-email/db'

await pushSchema(db) // creates the table, once
const otp = createOtpEmail({
  mail, from: 'login@example.com',
  store: dbOtpStore(db, { secret: env.OTP_SECRET }), // openssl rand -hex 32
  rateLimit: (email) => limiter.take(`code:${email}`), // true when this address may have another code
})
```

The table keeps an HMAC of each code. The secret is needed to work a code out, so keep it outside the database.

A store of your own needs four operations. `chargeAttempt` and `consume`
must each be a single atomic statement, and must report whether they changed a row:

```sql
-- chargeAttempt(key, codeHash, maxAttempts)
UPDATE otp_codes SET attempts = attempts + 1 WHERE key = $1 AND code_hash = $2 AND attempts < $3;
-- consume(key, codeHash)
DELETE FROM otp_codes WHERE key = $1 AND code_hash = $2;
```

This keeps the attempt limit exact when guesses arrive at the same moment, and lets a code work once. A new code comes
with a full set of attempts, so supply `rateLimit` to bound how many codes an address can request.

Give your store a `hashOtp(key, code)` too, for example with `hmacSign` from `@openprim/util/crypto` and a secret of yours. Without it the code
is kept as a plain SHA-256, and there are only a million codes to try for somebody who can read the table.

`verify` returns false for a wrong code, and throws for one that is too old or was tried too often. If only people with an account get
codes, catch both errors and answer exactly as you do for false, with the same status and code. Otherwise the answer tells who has one.

## Custom password hashing

Supply `passwordHasher` to `createCustomEngine` to use a host-managed password hasher.
It implements `hash(password)` and `verify(password, stored)`.
`verify` returns `{ ok, rehashNeeded }`. A successful result with `rehashNeeded: true`
requests an upgrade through `hash`. The upgrade writes only if the stored hash still
matches the one that was verified.

After rate limiting and before looking up the account, the first sign-in creates a
sentinel using `hash` and a random password. Concurrent attempts share initialization
and the next attempt retries a failed initialization. The hash is kept with your `passwordHasher` object, so make that once,
outside the request. Then an engine for every request, as on Workers, costs no extra hash. Unknown, disabled and passwordless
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

## Manage users

The custom engine has what a page for administrators needs. Check first that the visitor is one:

```ts
await engine.getUser({ email: 'ann@example.com' })                  // one user, or null
await engine.listUsers({ role: 'admin', status: 'active' })         // { users, total }

const { userId } = await engine.createUser({ email, roles: ['editor'] }) // an invite: no password yet
await engine.startSession(userId)                                        // signed in without a password

await engine.setUserRoles(userId, ['editor'], { keepOne: 'admin' })
await engine.disableUser(userId, { keepOne: 'admin' })
```

- `createUser` throws `EmailTakenError` for an address that is taken. Catch it with `isEmailTakenError` and tell your administrator.
  `errorResponse` from `@openprim/util/errors` answers it with a 500, because on a page for everybody it would tell who has an
  account. Whoever has no password can't sign in with one until
  `setPassword`.
- `startSession` asks no questions, so call it only after you know who it is, for example after a link by email.
- With `keepOne`, the last active user with that role keeps it: the call throws `LastOfRoleError`. This also holds when two
  administrators remove each other at the same moment.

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
