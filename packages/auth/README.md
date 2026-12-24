# @openprim/auth

Sign-in with email and password, kept in your own Postgres or Cloudflare D1 with Drizzle. Sessions renew themselves and end at once when you say so, and a link for a new password works once.

More on the package page: [openprim.net/packages/auth](https://openprim.net/packages/auth)

Signing in, staying signed in and signing out are one call each.

```sh
npm install @openprim/auth @openprim/util @openprim/db drizzle-orm
```

```ts
import { createCustomAuth, pushSchema } from '@openprim/auth/engine-custom'
import { handleAuth } from '@openprim/auth/http'
import { errorResponse } from '@openprim/util/errors'

await pushSchema(db) // creates the tables, once

export const auth = createCustomAuth({
  db,
  origin: 'https://app.example.com',
  roles: { viewer: ['content.read'], editor: ['content.publish'], admin: ['users.manage'] },
  jwtSecrets: [env.JWT_SECRET], // openssl rand -hex 32
  pepper: env.PASSWORD_PEPPER,  // openssl rand -hex 32
})

// One address for the browser: who is signed in, sign in, sign out
export const authRoute = (request: Request) => handleAuth(request, { auth, origin: 'https://app.example.com' })

const texts = {
  INVALID_SESSION: 'Please sign in.', ROLE_DENIED: 'You may not do this.', WRONG_ORIGIN: 'Please do this on our own website.',
  INTERNAL: 'Please try again later.',
}

// Every other route
export async function publishPost(request: Request) {
  const answer = new Headers() // takes the cookies of a renewed session, and they reach the browser with an error, too
  try {
    const user = await auth.require(request, 'editor', answer) // or an error: 401, 403
    return Response.json(await publish(db, user, await request.json()), { headers: answer })
  } catch (error) {
    return errorResponse(error, texts, { answer })
  }
}
```

`db` is a client of `@openprim/db`, for Postgres or D1: see [The database](#the-database). `env` holds your secrets, and `publish` is your own.

In React, `httpAuth('/api/auth')` of [`@openprim/auth-react`](https://www.npmjs.com/package/@openprim/auth-react) speaks to `authRoute`.

`user` is `{ userId, capabilities, tenantId?, sessionId, roles }`. Every other package takes it as the one who does something, and
`can(user, 'content.publish')` from `@openprim/util/actor` asks what they may do.

- **`auth.getSession(request, answer)`** gives the user, or null when nobody is signed in. Use it for pages that everybody may see.
- **A session renews itself** when its first 15 minutes are over, and ends after 30 days without a visit. The new cookies are in `answer`. Send it with
  every response, also with an error. When a response gets lost on its way, the browser renews again with the cookie it has, and nobody is signed out.
- **A stolen cookie is noticed** after the thief and the owner have both used the session since it was renewed, at the latest when it renews the next
  time: then all sessions of the user end, and the owner signs in again.
- **A change that comes from another website is refused** with a 403. Only `GET`, `HEAD` and `OPTIONS` may come from anywhere, so
  never change anything in those. `origin` takes a list, too. Behind a proxy it is the address that visitors see.
- **Browsers say by themselves where a request comes from.** A client of your own or a test that signs in with cookies has to send the header
  `origin` with one of these addresses. A script with a [key](#keys-for-scripts) doesn't need it.
- The cookies are `HttpOnly`, `SameSite=Lax` and `Secure`. On `http://localhost` they work without https.

## One address for the browser

`handleAuth` answers `GET` with `{ user }`, which is null when nobody is signed in, signs in with `POST`, and signs out with `DELETE`. It fits
`createCustomAuth`, `createBetterAuth` and `createAuth`. Its texts are English, and `texts: { INVALID_CREDENTIALS: '…' }` replaces them one by one.

New accounts and forgotten passwords go through a link by email. The email and the page behind the link stay yours. With `createCustomAuth`:

```ts
const links = dbLinks(db) // from @openprim/auth/links, whose own pushSchema(db) creates the table

async function sendLink(email: string) {
  const user = await auth.getUser({ email })
  if (user?.status !== 'active') return // nobody, or somebody who was disabled
  const secret = await links.issue(db, { purpose: 'password', userId: user.userId, minutes: 60 })
  await mail.send({ from, to: email, subject: 'Your password', text: `https://app.example.com/password#secret=${secret}` })
}

handleAuth(request, {
  auth, origin,
  async signUp(email) {
    // Without a password, so nobody can sign in yet. Give a role from your list that everybody may have.
    if (!(await auth.getUser({ email }))) await auth.createUser({ email, roles: ['viewer'] })
    await sendLink(email)
  },
  requestPasswordReset: sendLink,
  async resetPassword(secret, password) {
    const userId = await links.use(db, { purpose: 'password', secret })
    if (userId) await auth.setPassword(userId, password)
    return userId !== null
  },
  background: (work) => context.waitUntil(work), // on a server of your own: () => {}
  rateLimit: env.EMAIL_LIMITER, // emails to one address, such as 3 in 10 minutes
  visitorLimit: limitVisitors(env.VISITOR_LIMITER, (request) => request.headers.get('cf-connecting-ip')), // from one visitor, such as 20. From @openprim/util/rate-limit
})
```

- **No answer says who has an account.** Both calls get the same answer at once, and the rest happens in `background`. So tell your visitors "We have sent
  you an email if this address is right", and never more. A wrong password looks like an unknown email.
- **Nobody types a password for a new account before the link.** The address could belong to somebody else.
- **If people can also sign in through another provider,** connect the two only by an address that this provider has confirmed.
- **It needs both limits.** Without `visitorLimit`, from `@openprim/util/rate-limit`, one visitor could ask for as many different addresses as they like, and
  each would get an account and an email.
- **An email that is on its way in `background` is lost when the server stops,** and the visitor has to ask again. If that is not enough, let `signUp` and
  `requestPasswordReset` only save a job.
- When `setPassword` fails, the link is used up and they need a new one. On Postgres, [one transaction](#links-that-work-once) saves both or nothing.
- On a new site, offer `signUp` only after the [first admin](#the-first-admin-of-an-empty-site) is there, because that needs a table without users.
- A new password has at least 8 characters, or `minPasswordLength`. It ends all sessions of the user, so they sign in with it afterwards.
- Leave out what you don't offer.

## Roles

List them once, the lowest first, each with what it adds. Here an editor may read and publish, and `auth.require(request, 'viewer', answer)`
lets editors and administrators in, too. A role that is not on the list gives nothing. TypeScript knows the names. A list of roles in
the database that can't be read gives nothing either, and only an account with the status `active` gets in.

`createUser` without `roles` gives the role `user`. If everybody who signs up may come in, start the list with it: `{ user: [], editor: [...] }`.

What somebody may do in one customer or team comes from [`@openprim/tenancy`](https://www.npmjs.com/package/@openprim/tenancy). There each
role lists everything it may do, and not only what it adds.

## Cookies that you have already

```ts
createCustomAuth({ …, cookies: { access: { name: 'app_at', path: ['/api', '/admin'] }, refresh: { name: 'app_rt', path: '/api/refresh' } } })
```

They are `access_token` and `refresh_token` at `/` unless you say otherwise. Take the names and paths that your app has now, and
everybody stays signed in. **To change a path, change the name too:** a browser keeps the cookie at the old path beside the new
one and sends its old token, and that looks like a stolen one and ends all sessions of the user.

A session renews itself only where the browser sends the refresh cookie. With a path such as `/api/refresh`, put `handleAuth` there, and
let your pages ask it with `GET` after a 401. With `/`, every route renews.

**Two apps on one host need different names,** also on two ports of `localhost`. Cookies don't know ports, so each app would replace those of
the other.

## Keys for scripts

A key belongs to a user and can do what this user can do at that moment:

```ts
const { id, key } = await auth.keys.issue({ userId, label: 'Backup', expiresAt: null }) // show `key` once
await auth.keys.list({ userId })       // { items, nextCursor }
await auth.keys.revoke({ id, userId }) // false when this user has no such key
```

A script sends `Authorization: Bearer <key>`, and `auth.require` takes it like a session. Then the cookies of the request don't count,
and it may come from anywhere. For keys with permissions of their own, there are [API keys](#api-keys).

## An engine of your own

`createAuth` from `@openprim/auth` puts the same calls on top of four functions that you write: `signIn`, `verifySession`, `refresh` and `signOut`.

```ts
const auth = createAuth(engine, { origin, roles, getRoles: async (userId) => rolesFromYourTable(userId) })
```

## What to install

`createAuth`, `/http`, `/otp-email` and `/oidc-client` work without a database. `/oidc-client` needs `openid-client`.
These entries keep their data in your database through Drizzle, so your project needs `drizzle-orm` too. All but the first three
also take a client of `@openprim/db`, because they need its transactions:

| Import | Install |
| --- | --- |
| `@openprim/auth/api-keys`, `/links`, `/otp-email/db` | `npm install drizzle-orm` |
| `@openprim/auth/oauth-provider` | `npm install drizzle-orm @openprim/db` |
| `@openprim/auth/engine-custom` | `npm install drizzle-orm @openprim/db` |
| `@openprim/auth/first-admin` | `npm install drizzle-orm @openprim/db` |
| `@openprim/auth/engine-better-auth` | `npm install drizzle-orm @openprim/db better-auth` |
| `@openprim/auth/oidc-provider-better-auth` | `npm install drizzle-orm @openprim/db better-auth@1.7.4 @better-auth/oauth-provider@1.7.4 @better-auth/core@1.7.4` |

`pushSchema(db)` from each of these entries creates its tables, once. With Drizzle Kit, export the tables from your schema file
instead. `/first-admin` exports no table, so put the SQL of `firstAdminCreationSql()` into a migration.

`/otp-email` and `/first-admin` send emails with the `mail` that you pass. That is `createMail` or an adapter of
[`@openprim/mail`](https://www.npmjs.com/package/@openprim/mail), after `npm install @openprim/mail`, or an object of your own with a `send` that takes
`{ from, to, subject, text }`. Before they call it, they refuse a wrong address, an empty subject or text, and a line break in the subject.

## The database

On Postgres, `createCustomAuth` needs transactions: a client such as `neon` from `@openprim/db/neon`, or a transaction of yours at
`READ COMMITTED`. With another isolation level, it can't end the sessions of somebody whose old cookie was used again: `getSession` throws `SessionCheckError`
with a `RefreshTransactionIsolationError` as its `cause`.

It also runs on Cloudflare D1, and so do `/api-keys`, `/links`, `/otp-email/db`, `/first-admin` and `/oauth-provider`. Pass the client as it is:

```ts
import { createCustomAuth, customAuthSchema, pushSchema } from '@openprim/auth/engine-custom'
import { d1 } from '@openprim/db/d1'

const db = d1(env.DB, customAuthSchema)
await pushSchema(db) // creates the three tables and adds what older ones lack
```

D1 has no transactions, so changes that belong together go out as one batch, which is saved as a whole or not at all. For
migration files, `customAuthD1Sql()`, `apiKeysD1Sql()`, `linksD1Sql()`, `otpD1Sql()` and `oauthProviderD1Sql()` give you the statements.

## Better Auth

```ts
import { createBetterAuth, pushSchema } from '@openprim/auth/engine-better-auth'

const auth = createBetterAuth({
  db, secret: env.AUTH_SECRET, baseURL: 'https://app.example.com/api/auth',
  roles: { user: [], admin: ['users.manage'] },
  getRoles: async (userId) => rolesFromYourTable(userId),
})
```

`signIn`, `require`, `getSession`, `signOut`, `createUser` and `endSessions` work as above. `auth.handler(request)` answers the
routes of Better Auth, for example for GitHub. Better Auth keeps one cookie of its own, and only this cookie signs somebody in.

It keeps no roles, so `getRoles` gives them. An empty list keeps somebody out. Without `getRoles`, everybody who signs in is a `user`.
`createBetterAuthOidc` from `/oidc-provider-better-auth` is the same and also signs people in to your other apps.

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

`endSessions(userId)` ends all sessions and keys of a user, on all devices. Both engines have it, and it also runs when the password
is reset or changed:

```ts
await auth.endSessions(userId)                       // an account that somebody else may have used
await auth.endSessions(userId, { keepTokens: true }) // a button "sign out everywhere"
```

| Ends | Custom engine | Better Auth |
| --- | --- | --- |
| Sessions on all devices | Yes | Yes |
| What works without a session | Keys for scripts | Refresh tokens and opaque access tokens of connected clients, with the OIDC provider |
| What the engine does not know | With `endTokens` | With `endTokens` |
| Also runs in | `setPassword`, `disableUser` | A password reset and a new password through `handler` |

`keepTokens` leaves the tokens of the last two kinds alone. `setPassword(userId, password, { keepTokens: true })` takes it too, for
somebody who only changes the password as a routine. Don't use it for a reset: whoever was in the account may have made a token.

If you use `/oauth-provider` or `/api-keys`, end their tokens in `endTokens`:

```ts
import { dbApiKeys } from '@openprim/auth/api-keys'
import { revokeTokensForSubject } from '@openprim/auth/oauth-provider'

const auth = createCustomAuth({
  …,
  endTokens: async (db, userId) => {
    await revokeTokensForSubject(db, userId) // the subjectId that you gave to authorize()
    await dbApiKeys(db).revokeAll(userId)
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

```ts
createCustomAuth({
  …,
  rateLimit: dbRateLimit(db, { name: 'sign-in', limit: 10, seconds: 600 }), // for one email. From @openprim/db/rate-limit, or Cloudflare's rate limiter
  visitorLimit: limitVisitors( // for one visitor, from @openprim/util/rate-limit
    dbRateLimit(db, { name: 'visitors', limit: 100, seconds: 600 }), (request) => request.headers.get('cf-connecting-ip')),
})
```

Both are asked before the password is looked at, the visitor first. When one of them is used up, `signIn` throws `RateLimitedError`, a 429. The
number for a visitor is the higher one, because a whole office can share an address. Take that address from a header that your host sets.
`auth.checkPassword(userId, password)`, for a page that asks for the password again, asks `rateLimit` for the user.

Better Auth takes both settings, too, also for a sign-in that comes in through `handler`. For all other requests to `handler`, sign-up and
password reset included, it has a limiter of its own. That one is on when `NODE_ENV` is `production`, and counts in the memory of one
process. On Workers or with several servers, limit these requests in your route, with a store that all of them share.

## When the session can not be checked

`getSession` gives null for a visitor who is not signed in. When it could not find out, for example because the database does not
answer, it throws `SessionCheckError`, a 503, and leaves the cookies alone: the visitor is still signed in when the database is back.
The message never says what went wrong. `cause` does, and `errorResponse` writes it to your log.

In an engine of your own, `verifySession` and `refresh` give null for a token that is wrong or has ended, and throw only when they could
not find out.

## API keys

For keys with permissions of their own, such as one that may only read the orders of a team. An `owner` is what you say: a user, a team
or a website.

```ts
import { dbApiKeys, pushSchema } from '@openprim/auth/api-keys'

await pushSchema(db) // creates the table, once
const keys = dbApiKeys(db)

const { id, key } = await keys.issue({ owner: team.id, capabilities: ['orders.read'], expiresAt: null }) // show `key` once
const found = await keys.verify(key)       // { id, owner, capabilities }, or null when it is wrong, revoked or too old
await keys.list({ owner: team.id })        // { items, nextCursor }
await keys.revoke({ id, owner: team.id })  // false when this owner has no such key
await keys.revokeAll(team.id)
```

- Check before `issue` that the signed-in user may do all of this themselves.
- **Before you give the first key a name, update every server.** With `name: 'Backup'`, `issue` saves a name for the list, so that people know
  which key to revoke. It needs no migration, but a version of this package whose `issue` takes no `name` refuses such a key. So don't go
  back to one afterwards, either. Keys without a name work with every version.
- The engines do not know which keys belong to a user, so call `revokeAll` in `endTokens`, or pass `isOwnerActive` to `dbApiKeys`.

[Generate and store API keys for your customers, in Node.js](https://openprim.net/guides/generate-store-api-keys-nodejs) has the routes for a settings page, and one that takes a key.

### A session or a key

`requestActor` says who sent a request, whether it was a person in the browser or a program with one of these keys:

```ts
import { requestActor } from '@openprim/auth'
import { assertCan } from '@openprim/util/actor'

// `teams` is from @openprim/tenancy. The keys of a team that is suspended stop working, too.
const keys = dbApiKeys(db, { isOwnerActive: async (id) => (await teams.getTenant(id))?.status === 'active' })

const actor = await requestActor(request, answer, {
  auth, keys,
  user: (user) => teams.actor(teamId, user.userId), // what a person may do in this team
})
if (!actor) return new Response(null, { status: 401, headers: answer })
assertCan(actor, 'orders.read') // a stranger is an actor who may do nothing
const orders = await listOrders(actor.tenantId)
```

- For a key, `actor` is `{ userId: 'key:…', tenantId: owner, capabilities }`. So a key gets only its own team: from here on, take `actor.tenantId`
  and not the `teamId` from the address.
- A key counts alone: when it's wrong, the answer is null, whatever cookies the request has.
- With `handleCalls` of `@openprim/util/calls`, pass `key: (key) => keyActor(keys, key)`, because a program sends no `Origin`.

## A database from an earlier version

`pushSchema(db)` of `@openprim/auth/engine-custom` adds what the tables lack, on Postgres and D1. If you write your migrations yourself:

```sql
ALTER TABLE user_sessions ADD COLUMN unused_refresh_token_hash text; -- before the new version starts, which reads it
```

Run `userSessionsIndexesSql()` once too, one statement at a time. On a large Postgres table, create the same indexes with
`CREATE INDEX CONCURRENTLY` instead, which does not hold up sign-ins. With tables of your own in `schema`, add the column there as well.

## Links that work once

`dbLinks` makes the links for an invite, a new password or a confirmed address. The email and the page stay yours:

```ts
import { dbLinks, pushSchema } from '@openprim/auth/links'

await pushSchema(db) // creates the table, once
const links = dbLinks(db)

// Somebody forgot the password
const user = await auth.getUser({ email })
if (user) {
  const secret = await links.issue(db, { purpose: 'reset', userId: user.userId, minutes: 30 })
  await sendResetEmail(user.email, `https://app.example.com/reset?secret=${secret}`)
}

// The page behind the link shows its form only for a link that works
if (await links.works({ purpose: 'reset', secret })) showForm()

// The form was sent
const userId = await links.use(db, { purpose: 'reset', secret }) // null: used before, too old or unknown
if (userId) await auth.setPassword(userId, password)
```

- **Answer the same whether the address exists or not,** or anybody can find out who has an account. Look the user up, make
  the link and send the email after the answer, for example with `ctx.waitUntil`, because the time it takes tells the same. Limit how
  often a link can be asked for, per address and per visitor.
- A user has one link per purpose. A new one ends the one before.
- A link knows the user and not the address it was sent to. To confirm an address, use the purpose `confirm:${email}` for `issue` and
  `use`, and put the address in the link too. Then mark it as confirmed only if the user still has this address.
- Pass a transaction instead of `db`, and the link counts as used only when your own change is saved. Call `createCustomAuth` for that transaction
  too, as below. The one on `db` uses another connection, and the two can wait for each other forever.
- The table keeps a hash and not the secret. `links.end(db, userId)` ends every link of a user. Call it in `endTokens`, so that a new
  password also ends a link that is still open.
- It runs on Postgres and on D1. D1 has no transactions, so check the new password before you call `use`.

```ts
await db.transaction(async (tx) => {
  const userId = await links.use(tx, { purpose: 'reset', secret })
  if (userId) await createCustomAuth({ ...config, db: tx }).setPassword(userId, password)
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
  rateLimit: dbRateLimit(db, { name: 'code', limit: 3, seconds: 600 }), // from @openprim/db/rate-limit, or Cloudflare's rate limiter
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
with a full set of attempts, so supply `rateLimit` to bound how many codes an address can request. How many one visitor can request,
your route limits with `limitVisitors` of `@openprim/util/rate-limit`, before it calls `issueAndSend`.

Give your store a `hashOtp(key, code)` too, for example with `hmacSign` from `@openprim/util/crypto` and a secret of yours. Without it the code
is kept as a plain SHA-256, and there are only a million codes to try for somebody who can read the table.

`verify` returns false for a wrong code, and throws for one that is too old or was tried too often. If only people with an account get
codes, catch both errors and answer exactly as you do for false, with the same status and code. Otherwise the answer tells who has one.

## Passwords

`createCustomAuth` stores a hash of each password, mixed with your `pepper`. A copy of the table is of little use without it. For a password outside
of the user table, there are the same two calls:

```ts
import { hashPassword, verifyPassword } from '@openprim/auth/engine-custom'

const stored = await hashPassword(password, env.PASSWORD_PEPPER)
await verifyPassword(password, stored, env.PASSWORD_PEPPER) // true or false
```

`verifyPassword` also knows the hashes that `@openprim/util/password` stored in earlier versions. Whoever has one signs in as before, and
`auth.signIn` stores a new one with the pepper.

## Custom password hashing

Supply `passwordHasher` to `createCustomAuth` to use a host-managed password hasher.
It implements `hash(password)` and `verify(password, stored)`.
`verify` returns `{ ok, rehashNeeded }`. A successful result with `rehashNeeded: true`
requests an upgrade through `hash`. The upgrade writes only if the stored hash still
matches the one that was verified.

After rate limiting and before looking up the account, the first sign-in creates a
sentinel using `hash` and a random password. Concurrent attempts share initialization
and the next attempt retries a failed initialization. The hash is kept with your `passwordHasher` object, so make that once,
outside the request. Then a `createCustomAuth` for every request, as on Workers, costs no extra hash. Unknown, disabled and passwordless
accounts run the verifier against the sentinel and return `bad_credentials`. A wrong
password or a rejected verifier also returns `bad_credentials`.
Hashing failures surface as `PasswordHasherError` with code `AUTH_PASSWORD_HASH_FAILED`.
Use `isPasswordHasherError` to recognize that error across package instances.

### Migrate built-in hashes

**First, without `passwordHasher`, wait until `countStalePasswordHashes(db, pepperVersion)` is 0.** Hashes that `@openprim/util/password` stored in
earlier versions have no pepper. `createCustomAuth` knows them only as long as it hashes itself, and replaces each one at the next sign-in. With a
port, they go to the port. Whoever still has one then needs a new password, unless your `verify` asks `verifyPassword(password, stored, pepper)` for hashes that
start with `pbkdf2sha512$`.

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

What a page for administrators needs. Ask `auth.require(request, 'admin', answer)` first:

```ts
await auth.getUser({ email: 'ann@example.com' })          // { userId, email, roles, status, createdAt }, or null
await auth.listUsers({ role: 'admin', status: 'active' }) // { items, nextCursor }, and `total` with `total: true`

const { userId } = await auth.createUser({ email, roles: ['editor'] }) // an invite: no password yet
await auth.startSession(userId, answer)                                // signed in without a password

await auth.setUserRoles(userId, ['editor'], { keepOne: 'admin' })
await auth.disableUser(userId, { keepOne: 'admin' })
await auth.enableUser(userId)
```

- `createUser` saves the address in small letters and checks nothing else, so one with a space in front is another user. For an address that
  somebody typed, ask `normalizeEmail(email)` from `@openprim/auth` first: it takes the spaces around it away, too, and gives null when it is none.
- `createUser` throws `EmailTakenError` for an address that is taken. Catch it with `isEmailTakenError` and tell your administrator.
  `errorResponse` answers it with a 500, because on a page for everybody it would tell who has an account. Whoever has no
  password can't sign in with one until `setPassword`.
- `startSession` asks no questions, so call it only after you know who it is, for example after a link by email.
- With `keepOne`, the last active user with that role keeps it: the call throws `LastOfRoleError`. This also holds when two
  administrators remove each other at the same moment.
- `disableUser` ends all sessions and keys of a user. They stay ended after `enableUser`: the user signs in again, with the password they had.
  `enableUser` throws `UserActivationError` when it can't, and does nothing for a user who is active.

## The first admin of an empty site

`createFirstAdmin` lets the owner of a new site create the first account: they get a link by email, choose a password, and have the role that
you say. It works only as long as there is no user at all, so open the sign-up for everybody afterwards.
Whoever opens the link gets the site, so check before `issue` that it is the owner who asks, for example with a secret from your settings.

```ts
import { createFirstAdmin, pushSchema } from '@openprim/auth/first-admin'

await pushSchema(db) // creates the table, once
const first = createFirstAdmin({
  db, dialect: 'postgres', scope: 'site-setup', pepper: env.PASSWORD_PEPPER,
  roles, role: 'admin', // the list that you give to createCustomAuth, and the one role that they get
  page: 'https://app.example.com/install', // the link adds #proof=…
  mail, from: 'setup@example.com', rateLimit: env.SETUP_LIMITER,
})

await first.issue(email)                 // sends the link
const claim = await first.verify(proof)  // from the page, or null
if (claim) await db.transaction((tx) => first.provisionPostgres(tx, claim, password))
```

On D1, `dialect` is `sqlite` and `await first.prepareD1(db, claim, password)` gives you the statements for `db.batch`. Put your own first rows into the
same transaction or batch, and a site is set up as a whole or not at all. The transaction can be at `READ COMMITTED`, which is the default, or at
`SERIALIZABLE`. A `role` that is not in `roles` is an error before the first link goes out.

## Better Auth: no JWT with every session

Better Auth puts a JWT into the header `set-auth-jwt` of every answer of `/get-session`. If you only use cookies, turn it off with
`disableSettingJwtHeader: true`. `/token` and `/jwks` go on. It also keeps sign-in working when the signing key in the table `jwks` was
encrypted with another `secret`. It does not repair that key: `/token` still fails until the old secret is back or the rows of `jwks` are deleted.
