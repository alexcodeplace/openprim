# @openprim/auth

## 0.8.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/util@0.8.2

## 0.8.1

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.
- Updated dependencies [b75524c]
  - @openprim/util@0.8.1

## 0.8.0

### Minor Changes

- f10dcf3: - An API key can have a name: `keys.issue({ owner, name: 'Backup', capabilities })`, and `keys.list` gives it back. It needs no migration. Versions before this one refuse a key with a name, so update every server before you give the first one, and don't go back after it. Keys without a name work with every version.
  - `requestActor(request, answer, { auth, keys, user })` says who sent a request: somebody with a session, or a program with an API key. `keyActor(keys, key)` does it for a key alone.
  - `normalizeEmail(email)` is the check that this package does itself: the address in small letters, or null when it is not exactly one. `createUser` stays as it is.

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0

## 0.7.0

### Minor Changes

- 21ca1b2: `@openprim/auth` no longer installs `@openprim/mail`. Only `/first-admin` and `/otp-email` send emails, and they send them with the `mail` that you pass. If your app imports `@openprim/mail`, install it yourself: `npm install @openprim/mail`.
  
  `createMail` and the adapters of `@openprim/mail` fit as before, and an object of your own with `send({ from, to, subject, text })` fits, too. Its type is `MailSender`.
  
  A wrong address, an empty subject or text, and a line break in the subject are still refused before anything is sent, also when you pass an adapter as it is. `/otp-email` now refuses them before it stores the code, too, so an earlier code still works. For an address that no email can go to, such as `ann@example..com`, `issueAndSend` throws the error with the code `OTP_EMAIL_INVALID` and the status 422, where your visitor got a general error before.
  
  For a wrong `from`, subject or text, the error of `/otp-email` still has the name `MailValidationError` and a `field`, but it is no longer an `instanceof` the class in `@openprim/mail`, so check its `name`.

## 0.6.2

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/mail@0.5.3

## 0.6.1

### Patch Changes

- 69bc953: The README of each of these packages begins with an install line that has everything its first example needs, and the examples of `ai`, `cache` and `realtime` are new.
- 6a201ff: `pushSchema` of `/engine-better-auth`, `/oidc-provider-better-auth`, `@openprim/jobs` and `/outbox` throws when your app already has another table with the same name, such as `session`, `account`, `jobs` or `outbox`. Before, the first sign-in or job failed.
- Updated dependencies [338591b]
- Updated dependencies [69bc953]
  - @openprim/util@0.6.1

## 0.6.0

### Minor Changes

- 7d72d62: Nobody is signed out because the answer of a renewal got lost, for example when somebody leaves a page while it loads. The browser renews again with the cookie it has, however long that takes and however often it happens.
  
  **The table `user_sessions` gets a column.** Add it before you start the new version, which reads it:
  
  - `pushSchema(db)` from `@openprim/auth/engine-custom` does it, on Postgres and D1.
  - With Drizzle Kit, make a migration.
  - By hand: `ALTER TABLE user_sessions ADD COLUMN unused_refresh_token_hash text`.
  - With a table of your own in `schema`, add `unusedRefreshTokenHash: text('unused_refresh_token_hash')`.
  
  Sessions that are there go on. An empty column means that the last answer arrived.
  
  A stolen cookie is still noticed. When an old one comes back after somebody has used the new one, all sessions of the user end. The access token now says which renewal it came with, so the next request of the browser already shows that the answer arrived.
- 84a90de: `@openprim/auth/oauth-provider` runs on Cloudflare D1, too. Pass the client of `d1` to the same functions. `pushSchema(db)` creates the tables, and `oauthProviderD1Sql()` gives the statements for a migration file.
  
  With `createCustomAuth` on D1, `revokeTokensForSubject(db, userId)` now works in `endTokens`.
- d62cb13: API keys have the same four words as the keys for scripts of `createCustomAuth`: `issue`, `verify`, `list` and `revoke`. `list` is new and says whose key it is, what it may do and when it was last used. **The keys that you gave out go on working,** and the table stays as it is.
  
  | Before, from `@openprim/auth/api-keys` | After |
  | --- | --- |
  | | `const keys = dbApiKeys(db)` |
  | `issueApiKey(db, { owner, issuedBy: { owner }, scopes, expiresAt })` | `keys.issue({ owner, capabilities, expiresAt })` |
  | `verifyApiKey(db, key)` with `{ id, owner, scopes }` | `keys.verify(key)` with `{ id, owner, capabilities }` |
  | `ApiKeyRevokedError`, `ApiKeyExpiredError` from `verifyApiKey` | `null`, as for a key that is wrong |
  | `verifyApiKey(db, key, { isOwnerActive })` | `dbApiKeys(db, { isOwnerActive }).verify(key)` |
  | `verifyApiKey(db, key, { now, onLastUsedAtUpdateError })` | removed. A key works also when its last use can't be noted |
  | `revokeApiKey(db, { id, owner })` | `keys.revoke({ id, owner })` |
  | `revokeApiKeysForOwner(db, owner)` | `keys.revokeAll(owner)` |
  | `ApiKeyOwnerMismatchError` | removed, with `issuedBy`. Check yourself that the signed-in user may make a key for this owner |
  | `InvalidApiKeyOwnerError`, `InvalidApiKeyScopesError` | `TypeError` |
  | `ApiKeyLastUsedAtUpdateError`, `ApiKeyError`, `isApiKeyError`, `isApiKeyExpiredError`, `isApiKeyRevokedError`, `isApiKeyOwnerMismatchError`, `isApiKeyLastUsedAtUpdateError`, `isInvalidApiKeyOwnerError`, `isInvalidApiKeyScopesError`, `IssueApiKeyInput`, `IssuedApiKey`, `VerifiedApiKey`, `VerifyApiKeyOptions` | removed |
- 516809f: One way to limit how often a visitor may do something: `limitVisitors` from `@openprim/util/rate-limit`.
  
  ```ts
  const visitorLimit = limitVisitors(env.VISITOR_LIMITER, (request) => request.headers.get('cf-connecting-ip'))
  
  createCustomAuth({ …, rateLimit, visitorLimit })
  ```
  
  It counts an IPv6 visitor by the network, the first 64 bits, because one home or server has all addresses in it. The visitor and the email now have numbers of their own: a whole office can share an address, and an email belongs to one person.
  
  - `createCustomAuth` and `createBetterAuth` take `visitorLimit` beside `rateLimit`, which counts one email.
  - `handleAuth` needs both when it sends emails.
  - `uploads.receive(request, { …, visitorLimit })` asks it before the file is read.
  - `visitorLimit.check(request, 'contact')` does the same in a route of your own. It throws `RateLimitedError`, a 429 in `errorResponse`.
  
  | Before | After |
  | --- | --- |
  | `RateLimitedError` from `@openprim/auth` is an `AuthError`: `error instanceof AuthError` | It is the one of `@openprim/util/rate-limit`, with the same name and code, and still comes from `@openprim/auth`, too: `error instanceof RateLimitedError` |
- 6ec604a: Three helpers that existed under two names have one name each.
  
  **Everybody can still sign in.** `verifyPassword` of `@openprim/auth/engine-custom` knows the hashes of both helpers, and `createCustomAuth` too. A hash from `@openprim/util/password` is replaced by one with your `pepper` when that person signs in. The hashes of tokens are the same as before.
  
  | Before | After |
  | --- | --- |
  | `import { hashToken } from '@openprim/util/tokens'`, `hashToken(token)` | `import { sha256 } from '@openprim/util/crypto'`, `sha256(token)` |
  | `import { issueCsrfToken } from '@openprim/util/csrf'`, `issueCsrfToken()` | `import { generateOpaqueToken } from '@openprim/util/tokens'`, `generateOpaqueToken()` |
  | `import { hashPassword, verifyPassword } from '@openprim/util/password'` | `import { hashPassword, verifyPassword } from '@openprim/auth/engine-custom'` |
  | `hashPassword(password)` | `hashPassword(password, pepper)`, where `pepper` is a secret of yours: `openssl rand -hex 32` |
  | `verifyPassword(password, stored)` | `verifyPassword(password, stored, pepper)` |
  | `import type { DeriveBitsFn } from '@openprim/util/password'` | `import type { DeriveBitsFn } from '@openprim/auth/engine-custom'` |
  
  If your own `passwordHasher` calls the two of `@openprim/util/password`, leave it out and pass only `pepper`.
- 6e415ff: Signing in needs one route on your server and one line in the browser. They are tested against each other.
  
  ```ts
  // the server
  import { handleAuth } from '@openprim/auth/http'
  export const authRoute = (request: Request) => handleAuth(request, { auth, origin: 'https://app.example.com' })
  
  // the browser
  import { AuthProvider, httpAuth } from '@openprim/auth-react'
  <AuthProvider client={httpAuth('/api/auth')}>…</AuthProvider>
  ```
  
  `handleAuth` also takes new accounts and forgotten passwords, with a link by email that you send. Both get the same answer for every address, and so does a failed sign-in. The password for a new account is chosen behind the link.
  
  ## `@openprim/auth-react`
  
  | Before | After |
  | --- | --- |
  | An `AuthClient` that you wrote | `httpAuth('/api/auth')`, or your own as before |
  | `signUp`, `requestPasswordReset` and `resetPassword` had to be there, and threw when your site did not have them | leave them out |
  | `AuthClient.signUp(input): Promise<Principal>` | `Promise<Principal \| null>`: null when they have to open a link first |
  | `const user = await signUp({ email, password })` with `useSignUp` | `user` can be null |
  | `SignUpInput` with `password: string` | `password?: string` |
  | `signIn(…).catch(() => {})`, and the same for the other calls | `void signIn(…)`. A failure is in `error`, and the call still throws if you wait for it |
  
  `httpAuth` takes only the answers of `handleAuth` for a success. When another page answers at this address, also with a 200, the call ends with an `AuthClientError`.
  
  New are `AuthClientError` and `isAuthClientError`, with the `code` and the `fields` that the server gave.
- 064afb1: Every limit is asked in the same way, the way of Cloudflare's rate limiter: `limit({ key })` gives `{ success }`. So `rateLimit: env.CODE_LIMITER` fits as it is.
  
  New in `@openprim/db/rate-limit`: `dbRateLimit(db, { name, limit, seconds })` counts in your Postgres or D1, together for all servers. Call `pushSchema(db)` once, or with Drizzle Kit export `rateLimits` from your schema file. The table is called `rate_limit_counts`.
  
  ## `createOtpEmail` from `@openprim/auth/otp-email`
  
  | Before | After |
  | --- | --- |
  | `rateLimit: async (email) => true` when the address may have another code | `rateLimit: { limit: async ({ key }) => ({ success: true }) }`, or `dbRateLimit(db, { name: 'code', limit: 3, seconds: 600 })` |
  | The function got the address | `key` is `auth:code:` and the address |
- 560168d: Signing in, staying signed in and signing out are one call each. `createCustomAuth` sets the cookies, renews a session, knows what each role may do, and refuses a change that comes from another website.
  
  ```ts
  const auth = createCustomAuth({
    db, jwtSecrets, pepper,
    origin: 'https://app.example.com',
    roles: { viewer: ['content.read'], editor: ['content.publish'], admin: ['users.manage'] },
  })
  
  await auth.signIn(request, { email, password }, answer)
  const user = await auth.require(request, 'editor', answer) // { userId, capabilities, tenantId?, sessionId, roles }
  await auth.signOut(request, answer)
  ```
  
  `answer` is the `Headers` of your response. Send it with every response, also with an error: `errorResponse(error, texts, { answer })`. It can hold the cookies of a renewed session.
  
  **What you have stored stays valid.** Users, passwords, sessions and keys go on, and so do the tokens in the cookies.
  
  **Give `cookies` the names and paths that your app has now,** and everybody stays signed in: `cookies: { access: { name, path }, refresh: { name, path } }`. If you change a path, choose a new name too. A browser keeps the cookie at the old path beside the new one, and its old token ends all sessions of the user.
  
  **Two apps on one host need different names for their cookies,** also on two ports of `localhost`.
  
  **A client of your own or a test that uses the cookies has to send `origin`,** with the address of your site, to sign in, to sign out and to change
  something. Browsers do it by themselves. Scripts with a key don't need it.
  
  **`roles` lists the lowest role first, and each with what it adds.** A role that a user has and that is not on the list gives nothing, and neither does a list in the database that can't be read. Only an account with the status `active` gets in. `createUser` without roles still gives `user`, so start with `user: []` if everybody who signs up may come in.
  
  ## `@openprim/auth`
  
  | Before | After |
  | --- | --- |
  | `getSession(headers, engine, { accessCookieName })`, `createAuth(engine).getSession(headers)` | `auth.getSession(request, answer)` |
  | `requireRole('editor', ['viewer', 'editor', 'admin'])(principal)` | `await auth.require(request, 'editor', answer)` |
  | `isAtLeastRole(principal, 'editor', hierarchy)` | `user.roles.includes('editor')`: `roles` has all lower ones, too |
  | `requirePermission('posts.write')(principal)` | `assertCan(user, 'posts.write')` from `@openprim/util/actor` |
  | `hasPermission(principal, 'posts.write')` | `can(user, 'posts.write')` from `@openprim/util/actor` |
  | `PermissionDeniedError` | `PermissionDeniedError` from `@openprim/util/actor` |
  | `RevokedSessionError`, `EngineMismatchError` | removed, nothing threw them any more |
  | `Principal` with `capabilities?` | `capabilities` is always there |
  | `createAuth(engine)` | `createAuth(engine, { origin, roles, cookies?, getRoles? })` |
  | `createAuth(engine).signIn({ email, password })`, `.refresh(token)`, `.signOut(sessionId, refreshToken)` | `auth.signIn(request, { email, password }, answer)`, `auth.getSession(request, answer)`, `auth.signOut(request, answer)` |
  | An `AuthEngine` of your own with `signOut(sessionId, refreshToken?)`, `createUser`, `setPassword`, `verifyPassword`, `accessCookieName` | `signIn(credentials, request)`, `verifySession(token)`, `refresh(token)` and `signOut({ accessToken?, refreshToken? })`, nothing else |
  | `new RoleDeniedError(message, role, principal)`, `new RateLimitedError(message, scope)`, `new UserNotFoundError(message, userId)` | `new RoleDeniedError(role)`, `new RateLimitedError()`, `new UserNotFoundError(userId)` |
  | `SignInResult`, `RefreshResult` | `SessionTokens` |
  | `RateLimitHook`, `RateLimitScope` | `RateLimit` |
  | `Session`, `CreateUserInput`, `GetSessionOptions`, `SessionEnder`, `UserAdminEngine`, `CustomEngine` | removed. `CustomAuth` from `/engine-custom` has all calls |
  
  ## `@openprim/auth/engine-custom`
  
  | Before | After |
  | --- | --- |
  | `createCustomEngine({ db, jwtSecrets, pepper, accessCookieName })` | `createCustomAuth({ db, jwtSecrets, pepper, origin, roles, cookies? })` |
  | `engine.signIn({ email, password })`, then your own cookies | `auth.signIn(request, { email, password }, answer)` |
  | `engine.verifySession(token)`, `engine.refresh(token)` | `auth.getSession(request, answer)` or `auth.require(request, role, answer)` |
  | `engine.signOut(sessionId, refreshToken)` | `auth.signOut(request, answer)` |
  | `engine.startSession(userId)` | `auth.startSession(userId, answer)` |
  | `engine.verifyPassword(password, storedHash)` | `auth.checkPassword(userId, password)` |
  | `engine.getUser({ id })` | `auth.getUser({ userId })` |
  | `engine.listUsers({ limit, offset })` with `{ users, total }` | `auth.listUsers({ limit, cursor, total: true })` with `{ items, nextCursor, total }` |
  | A user is `{ id, …, createdAt: string }` | `{ userId, …, createdAt: Date }` |
  | `rateLimit: async (scope, key) => ({ allowed })` | `rateLimit: { limit: async ({ key }) => ({ success }) }`, for example a rate limiter of Cloudflare as it is |
  | `rateLimit` also asked for `auth.refresh` | only before a password is looked at, for one email. `visitorLimit` counts by visitor |
  | `pepper: { currentVersion: 'v1', secrets: { v1: secret } }` | goes on, and `pepper: secret` means the same |
  | `issueServiceToken(db, tables, { userId, label, ttlMs })` with `{ id, token }` | `auth.keys.issue({ userId, label, expiresAt })` with `{ id, key }` |
  | `resolveServiceToken(db, tables, token)` | `auth.require` takes `Authorization: Bearer …`, or `auth.keys.verify(key)` |
  | `listServiceTokensForUser(db, tables, userId)` | `auth.keys.list({ userId })` with `{ items, nextCursor }` |
  | `revokeServiceToken(db, serviceTokens, id)` | `auth.keys.revoke({ id, userId })` |
  | `revokeServiceTokensForUser(db, serviceTokens, userId)` | `auth.endSessions(userId)` |
  | `bumpSessionVersion(db, authUsers, userId)` | `auth.endSessions(userId, { keepTokens: true })` |
  | `rotateRefreshToken(db, tables, token, jwtSecrets)`, `signSession(claims, secret, seconds)` | `auth.getSession(request, answer)` renews. `verifyAccessToken` still reads a token |
  | `lookupUserSessionState(db, userId)` | `auth.getUser({ userId })` |
  | `ACCESS_TOKEN_TTL_SECS`, `REFRESH_TOKEN_TTL_SECS` | removed, the cookies are set for you |
  | `UserActivationError`, `isUserActivationError`, `UserActivationErrorCode` | the same from `@openprim/auth` |
  | `CustomEngineConfig`, `UserSessionState`, `RateLimitHook`, `RateLimitScope` | `CustomAuthConfig`. The others are removed |
  
  ## `@openprim/auth/engine-better-auth` and `/oidc-provider-better-auth`
  
  | Before | After |
  | --- | --- |
  | `createBetterAuthRuntime(config)`, `createBetterAuthEngine(config)` | `createBetterAuth({ …, roles, getRoles? })` |
  | `createBetterAuthOidcRuntime(config)` | `createBetterAuthOidc({ …, roles, getRoles? })` |
  | `runtime.engine.signIn({ email, password })` | `auth.signIn(request, { email, password }, answer)`. The cookie of Better Auth is in `answer` |
  | `getSession(headers, runtime.engine, { accessCookieName: 'club.session_token' })` | `auth.getSession(request, answer)`. It knows the name of its cookie |
  | The session cookie sent as `Authorization: Bearer …` | send it as a cookie |
  | `runtime.engine.signOut(sessionId)` | `auth.signOut(request, answer)` |
  | `runtime.engine.createUser`, `runtime.engine.endSessions`, `runtime.handler`, `runtime.management` | the same on `auth` |
  | A wrong password throws an error of Better Auth | `InvalidSessionError`, a 401 with the code `INVALID_CREDENTIALS` |
  | An address that is taken throws an error of Better Auth | `EmailTakenError` |
  | `rateLimit: async (scope, email) => ({ allowed })` | `rateLimit: { limit: async ({ key }) => ({ success }) }`, and `visitorLimit` to count by visitor |
  | `engine.setPassword`, `engine.verifyPassword`, which only threw | removed |
  | `BetterAuthEngineConfig`, `BetterAuthRuntime`, `BetterAuthOidcRuntime` | `BetterAuthConfig`, `BetterAuth`, `BetterAuthOidc` |
  
  ## `@openprim/auth-react`
  
  | Before | After |
  | --- | --- |
  | `<RequireRole role="editor" hierarchy={['viewer', 'editor', 'admin']}>` | `<RequireRole role="editor">`: `user.roles` from `auth.getSession` has all lower ones, too |
- c48073f: The part that gives an empty site its first admin is called `/first-admin`. It was called `/email-ownership`. The table keeps its name and rows, and a link that was sent before the update still works.
  
  | Before | After |
  | --- | --- |
  | `@openprim/auth/email-ownership` | `@openprim/auth/first-admin` |
  | `createEmailOwnership({ ownerRole, verificationPage, … })` | `createFirstAdmin({ roles, role, page, … })`, where `roles` is the list that you give to `createCustomAuth` |
  | `rateLimit: async (email) => true` | `rateLimit: { limit: async ({ key }) => ({ success: true }) }`, for example a rate limiter of Cloudflare as it is |
  | `pepper: { currentVersion: 'v1', secrets: { v1: secret } }` | goes on, and `pepper: secret` means the same |
  | `owner.subjectId` from `verify` | `claim.userId` |
  | `emailOwnershipCreationSql()` | `firstAdminCreationSql()`, or `await pushSchema(db)` |
  | `EmailOwnershipError`, `isEmailOwnershipError` | `FirstAdminError`, `isFirstAdminError` |
  | The codes `EMAIL_OWNERSHIP_INVALID`, `EMAIL_OWNERSHIP_NOT_CURRENT`, `EMAIL_OWNERSHIP_RATE_LIMITED`, `EMAIL_OWNERSHIP_UNAVAILABLE` in `errorResponse` | `FIRST_ADMIN_INVALID`, `FIRST_ADMIN_NOT_CURRENT`, `FIRST_ADMIN_RATE_LIMITED`, `FIRST_ADMIN_UNAVAILABLE` |
  | `EmailOwnership`, `EmailOwnershipConfig`, `EmailOwnershipMode`, `EmailOwnershipErrorCode`, `VerifiedEmailOwner` | `FirstAdmin`, `FirstAdminConfig`, `FirstAdminMode`, `FirstAdminErrorCode`, `FirstAdminClaim` |
  
  A `role` that is not in `roles` is an error at once, before a link goes out.
  
  `issue`, `verify`, `currentAuthority`, `provisionPostgres` and `prepareD1` stay as they are. The transaction for
  `provisionPostgres` can be at `READ COMMITTED`, which is the default, or at `SERIALIZABLE`. With `REPEATABLE READ` it throws `FirstAdminError`.

### Patch Changes

- ed8b69f: One client for Neon that can also do transactions: `neon(url, schema)` from `@openprim/db/neon`. A query goes over HTTP, and a transaction opens a connection for itself and closes it at the end. So you no longer need one client for reading and another one for writing, and it fits every package that asks for transactions.
  
  | Before | After |
  | --- | --- |
  | `import { createNeonHttpClient } from '@openprim/db/postgres/neon-http'` or `'@openprim/db/neon-http'` | `import { neon } from '@openprim/db/neon'` |
  | `createNeonHttpClient({ connectionString, schema })` | `neon(connectionString, schema)` |
  | `createNeonHttpClient({ connectionString, schema, fetchOptions, logger })` | `neon(connectionString, schema, { fetchOptions, logger })` |
  | `createNeonServerlessClient({ connectionString, schema })` for each transaction, and `close()` | `neon(connectionString, schema).transaction(…)` |
  | `NeonHttpFetchOptions` | `NeonOptions['fetchOptions']` |
  
  **Update all `@openprim` packages together with this one.** A package from before this change takes `neon` for a client without transactions, and may then write without one.
  
  `neonServerless` stays, for connections that you keep open or prepare yourself.
- 8d5772a: `db.execute(…)` gives a plain list of rows with every client of this package, in a transaction and outside of one. Before, it was a list in a transaction and with postgres-js, and an object with `rows` everywhere else.
  
  | Before | After |
  | --- | --- |
  | `const { rows } = await db.execute(query)` | `const rows = await db.execute(query)` |
  | `(await db.execute(query)).rows[0]` | `(await db.execute(query))[0]` |
  | `Array.isArray(result) ? result : result.rows` | `result`. A helper like this still runs until you delete it, but TypeScript no longer knows `result.rows` |
  | `(await db.execute(query)).rowCount`, also `rowsAffected`, `affectedRows` or `count` | `(await db.execute(query)).length`, with `RETURNING id` at the end of the query |
  | `await db.batch([db.execute(query)])` of the Neon client gives an object with `rows` for it | gives the rows |
  | `(await fromDrizzle(db).execute(query)).rows` | `await fromDrizzle(db).execute(query)` |
  | `(await withTransactionIdentity(db).execute(query)).rows` | `await withTransactionIdentity(db).execute(query)`. It changes the client that you give it |
  | `{ execute(query): PromiseLike<unknown> }` as the `db` of `createFirstAdmin` | `Executes` from `@openprim/db`. Every client of `@openprim/db` fits it |
  
  TypeScript shows the code that has to change, except where a cast hides it. So also search for `as { rows` and `as any` beside `execute`.
  
  - **Update all `@openprim` packages together with this one,** because they now count on it.
  - **Give the packages a client of `@openprim/db`, or your own through `fromDrizzle(db)`.** A plain Drizzle client no longer fits, because its `execute` gives what its driver gives.
  - Your own Drizzle client stays as it is.
  - New types: `Executes` for a function that only runs SQL, `PgliteClient` for what `pglite` gives, and `PostgresJsClient` for what `postgresJs` gives. So you can export a function that returns one of these clients.
  - A query of Drizzle, such as `db.update(…)` without `returning()`, still gives what the driver gives.
  - `db.$client.query(…)` belongs to the driver and still gives `rows`.
- 468f53e: Shorter names, and one word for one thing. What you get from a provider or a database has its name: `resend(key)`, `paypal(options)`, `nodePg(url, schema)`. One secret is an argument of its own, with the options behind it. A store in your database starts with `db`, and stand-ins for tests say what they are.
  
  `resend`, `ses`, `postmark`, `brevo` and `sendgrid` check the message themselves and take `retry`, so `createMail` is only for a provider of your own. `nodePg` takes an address and opens the pool for you, and `db.close()` ends it. `sandbox: true` in `paypal`, `paypalHolds` and `paypalSaved` talks to PayPal's test site.
  
  The functions for email, `anthropic`, `openaiCompat`, `paypal`, `paypalHolds` and `paypalSaved` refuse a key that is missing, empty or not text when you call them, and not only at the first request. `openaiCompat('', { baseUrl })` is for a server of your own that needs no key.
  
  | Before | After |
  |---|---|
  | `makeAnthropicAdapter({ apiKey: key, ...more })` from `@openprim/ai/anthropic` | `anthropic(key, { ...more })` |
  | `makeGoogleAdapter({ apiKey: key, ...more })` from `@openprim/ai/google` | `google(key, { ...more })` |
  | `makeOpenAiCompatAdapter({ apiKey: key, ...more })` from `@openprim/ai/openai-compat` | `openaiCompat(key, { ...more })` |
  | `makeVercelEvaluationAdapter` from `@openprim/ai/vercel-evaluation` | `vercelEvaluation` |
  | `makeSystemOneEvaluationAdapter` from `@openprim/ai/systemone-evaluation` | `systemOneEvaluation` |
  | `makeMockAdapter` from `@openprim/ai/mock` | `createMock` |
  | `makeMockEvaluationAdapter` from `@openprim/ai/mock` | `createMockEvaluation` |
  | `AnthropicCreds` from `@openprim/ai/anthropic` | `AnthropicOptions` |
  | `GoogleCreds` from `@openprim/ai/google` | `GoogleOptions` |
  | `OpenAiCompatCreds` from `@openprim/ai/openai-compat` | `OpenAiCompatOptions` |
  | `new PaypalProvider(options)` from `@openprim/billing/paypal` | `paypal(options)` |
  | `createCache(createKvBackend(kv))` from `@openprim/cache/kv` | `kvCache(kv)` |
  | `createCache(createRedisBackend(redis))` from `@openprim/cache/redis` | `redisCache(redis)` |
  | `createRedisBackend(redis)` and `createRedisRefreshLock(redis)` from `@openprim/cache/redis`, each by itself | `sharedRedis(redis).backend` and `sharedRedis(redis).lock` |
  | `createKvBackend(kv)` from `@openprim/cache/kv`, by itself | gone. `kvCache(kv)` is the whole cache |
  | `createDurableObjectSnapshotStore` from `@openprim/cache/snapshot/durable-object` | `durableObjectSnapshots` |
  | `makeSettlementDispatch` from `@openprim/commerce-checkout/webhook` | `createSettlementDispatch` |
  | `createDbSettingsStore` from `@openprim/content/settings` | `dbSettings` |
  | `createContentSearchProvider` from `@openprim/content` | `createContentSearch` |
  | `createNodePgClient({ pool: new pg.Pool({ connectionString: url }), schema, ...more })` from `@openprim/db/postgres/node-pg` | `nodePg(url, schema, { ...more })` from `@openprim/db/node-pg` |
  | `createNodePgClient({ pool: new Pool({ connectionString: url }), schema, ...more })` | `nodePg(url, schema, { ...more })` |
  | `createNodePgClient({ pool, schema, ...more })` | `nodePg(pool, schema, { ...more })` |
  | `createPostgresJsClient({ connectionString: url, schema, ...more })` from `@openprim/db/postgres-js` | `postgresJs(url, schema, { ...more })` |
  | `createPostgresJsClient({ connectionString: url, ...more })` | `postgresJs(url, undefined, { ...more })` |
  | `createNeonServerlessClient({ connectionString: url, schema, ...more })` from `@openprim/db/neon-serverless` | `neonServerless(url, schema, { ...more })` |
  | `createNeonServerlessClient({ connectionString: url, ...more })` | `neonServerless(url, undefined, { ...more })` |
  | `createPgliteClient({ schema, ...more })` from `@openprim/db/pglite` | `pglite(schema, { ...more })` |
  | `createPgliteClient()` | `pglite()` |
  | `createPgliteClient({ ...more })` | `pglite(undefined, { ...more })` |
  | `createD1Client(binding, { schema, ...more })` from `@openprim/db/sqlite/d1` | `d1(binding, schema, { ...more })` from `@openprim/db/d1` |
  | `createD1Client(binding)` | `d1(binding)` |
  | `createD1Client(binding, { ...more })` | `d1(binding, undefined, { ...more })` |
  | `D1ClientOptions` from `@openprim/db/sqlite/d1` | `D1Options` from `@openprim/db/d1` |
  | `createDbSubmissionStore` from `@openprim/forms/store` | `dbSubmissions` |
  | `new MorningProvider(options)` from `@openprim/invoicing/morning` | `morning(options)` |
  | `new MorningProvider()` | `morning()` |
  | `new MockInvoiceProvider(issue)` from `@openprim/invoicing` | `createMockInvoicing(issue)` |
  | `new MockInvoiceProvider()` | `createMockInvoicing()` |
  | `createMorningClient` from `@openprim/invoicing/morning` | `morningClient` |
  | `createMorningIssuerVerifier` from `@openprim/invoicing/morning` | `morningVerifier` |
  | `createMorningDocumentReader` from `@openprim/invoicing/morning/read` | `morningReader` |
  | `pushInvoiceIssuersSchema` from `@openprim/invoicing/issuers` | `pushSchema` |
  | `pushInvoiceDocumentsSchema` from `@openprim/invoicing/documents` | `pushSchema` |
  | `makeResendAdapter({ apiKey: key, ...more })` from `@openprim/mail/resend` | `resend(key, { ...more })` |
  | `makePostmarkAdapter({ serverToken, ...more })` from `@openprim/mail/postmark` | `postmark(serverToken, { ...more })` |
  | `makeSendGridAdapter({ apiKey: key, ...more })` from `@openprim/mail/sendgrid` | `sendgrid(key, { ...more })` |
  | `makeBrevoAdapter({ apiKey: key, ...more })` from `@openprim/mail/brevo` | `brevo(key, { ...more })` |
  | `makeSesAdapter` from `@openprim/mail/ses` | `ses` |
  | `createMail(makeResendAdapter({ apiKey: key, ...more }))` from `@openprim/mail` | `resend(key, { ...more })` |
  | `createMail(makePostmarkAdapter({ serverToken, ...more }))` | `postmark(serverToken, { ...more })` |
  | `createMail(makeSendGridAdapter({ apiKey: key, ...more }))` | `sendgrid(key, { ...more })` |
  | `createMail(makeBrevoAdapter({ apiKey: key, ...more }))` | `brevo(key, { ...more })` |
  | `createMail(makeSesAdapter(options))` | `ses(options)` |
  | `createMail(makeResendAdapter({ apiKey: key }), { retry })`, and the same with the other providers | `resend(key, { retry })` |
  | `makeCaptureAdapter({ store, ...more })` from `@openprim/mail/capture` | `createMailCapture(store, { ...more })` |
  | `makeFakeMailAdapter` from `@openprim/mail/testing` | `createFakeMail` |
  | `makeResendScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `resendScheduler(key, { ...more })` |
  | `makeBrevoScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `brevoScheduler(key, { ...more })` |
  | `makeSendGridScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `sendgridScheduler(key, { ...more })` |
  | `makeResendBatch({ apiKey: key, ...more })` from `@openprim/mail/batch/resend` | `resendBatch(key, { ...more })` |
  | `makePostmarkBatch({ serverToken, ...more })` from `@openprim/mail/batch/postmark` | `postmarkBatch(serverToken, { ...more })` |
  | `ResendAdapterConfig` from `@openprim/mail/resend` | `ResendOptions` |
  | `PostmarkAdapterConfig` from `@openprim/mail/postmark` | `PostmarkOptions` |
  | `SendGridAdapterConfig` from `@openprim/mail/sendgrid` | `SendGridOptions` |
  | `BrevoAdapterConfig` from `@openprim/mail/brevo` | `BrevoOptions` |
  | `SesAdapterConfig` from `@openprim/mail/ses` | `SesOptions` |
  | `makeBrevoAdapter` from `@openprim/marketing/brevo` | `brevo` |
  | `makeSelfManagedAdapter` from `@openprim/marketing/self-managed` | `createSelfManaged` |
  | `createDbNotificationStore` from `@openprim/notifications/inbox` | `dbInbox` |
  | `createInboxChannel(createDbNotificationStore(options))` from `@openprim/notifications/inbox` | `dbInbox(options)` |
  | `createInboxChannel(store)` from `@openprim/notifications/inbox`, with a store of your own | gone. Write the channel yourself: `{ channel: 'inbox', send: async (message, recipient) => … }`, which saves the message with your `store.put` and gives `{ ok: true, id }` |
  | `createEmailChannel` from `@openprim/notifications/email` | `emailChannel` |
  | `createWebPushChannel` from `@openprim/notifications/webpush` | `webPushChannel` |
  | `createRealtimeClient({ url, ...more })` from `@openprim/realtime/client` | `createRealtime(url, { ...more })` |
  | `makeQueueConsumer` from `@openprim/realtime/server` | `createQueueConsumer` |
  | `RealtimeClientOptions` from `@openprim/realtime/client` | `RealtimeOptions` |
  | `makeQuerierRecordStore` from `@openprim/record-store/querier` | `dbRecords` |
  | `makeD1RecordStore` from `@openprim/record-store/d1` | `d1Records` |
  | `makeInMemoryRecordStore` from `@openprim/record-store` | `createMemoryRecords` |
  | `createTriadRbac` from `@openprim/tenancy/rbac-triad` | `dbRoles` |
  | `createR2Storage({ bucket, ...more })` from `@openprim/uploads/storage-r2` | `r2(bucket, { ...more })` |
  | `createR2MultipartStorage({ bucket, ...more })` from `@openprim/uploads/multipart-r2` | `r2Multipart(bucket, { ...more })` |
  | `createPostgresStorage` from `@openprim/uploads/storage-postgres` | `postgresStorage` |
  | `CreateR2StorageOptions` from `@openprim/uploads/storage-r2` | `R2Options` |
  | every name with `Seller` in it from `@openprim/commerce-marketplace/settlement`, `@openprim/commerce-marketplace/documents`, `@openprim/commerce-marketplace/purchase`, `@openprim/commerce-marketplace-react/settlement`, such as `applySeller` | the same with `Vendor`, such as `applyVendor` |
  | `PaypalProvider`, `MorningProvider` and `MockInvoiceProvider` as classes, for `new`, `extends` or `instanceof` | only types. `paypal(options)`, `morning(options)` and `createMockInvoicing(issue)` make them |
  | `stripe(options)` from `@openprim/billing/stripe` and `morning(options)` from `@openprim/billing/morning`, with options of the type `unknown` | the options need their type: `StripeCreds` or `MorningCreds` |
  | `getProvider`, `setProviderFactories`, and the types `BillingProviderName`, `ProviderFactory` and `ProviderFactories` from `@openprim/billing` | gone. Call `stripe(options)`, `morning(options)` or `paypal(options)` from its own path |
  | `getAdapter`, `registerMarketingAdapter`, and the types `MarketingAdapterName`, `MarketingAdapterFactory` and `MarketingAdapterDeps` from `@openprim/marketing` | gone. Call `brevo(options)` or `createSelfManaged(options)` from its own path, with `complianceStore` in the options |
  | `createSharedCache({ backend: createRedisBackend(redis), lock: createRedisRefreshLock(redis), namespace })` | `createSharedCache({ ...sharedRedis(redis), namespace })` |
  | `defineForm(form)` from `@openprim/forms` gives `{ ok, value }` | it gives the form, or throws a `FormDefinitionError`. `parseForm(form)` gives `{ ok, value }`, for a form out of your database |
  | `client.subscribe(listener)` and `client.retain()` of `@openprim/realtime/client`, for one kind of event | `const stop = live.on('order.paid', listener)`, which connects, too. The others stay |
  
  The import paths:
  
  | Before | After |
  |---|---|
  | `@openprim/db/postgres/node-pg` | `@openprim/db/node-pg` |
  | `@openprim/db/postgres/postgres-js` | `@openprim/db/postgres-js` |
  | `@openprim/db/postgres/neon-serverless` | `@openprim/db/neon-serverless` |
  | `@openprim/db/postgres/pglite` | `@openprim/db/pglite` |
  | `@openprim/db/sqlite/d1` | `@openprim/db/d1` |
  
  And the words in options, props and results. The columns in your database keep their names:
  
  | Before | After |
  |---|---|
  | `quantity` of a line in `@openprim/tax/calculator` and `/line-pricing`, of a `DocumentLineItem` in `@openprim/invoicing`, and of a line in `preparePurchase` and `PurchaseView` | `qty` |
  | `seller` of a `MarketplaceCatalogItem` | `vendor` |
  | `sellers` of `PurchaseSettlementFacts` | `vendors` |
  | `listAudit(db, { actor })` | `listAudit(db, { actorId })` |
  | `listAudit(db, { tenant })` | `listAudit(db, { tenantId })` |
  | `{ account, tenancy }` in `@openprim/entitlements` | `{ account, tenantId }` |
  | `<CartProvider initialCart>` | `<CartProvider initialData>` |
  | `<AuthProvider initialUser>` | `<AuthProvider initialData>` |
  | `onChange` of the editors in `@openprim/fields-react`, and of `<LanguageSwitcher>` | `onValueChange` |
  | `fetchImpl` in the options of `@openprim/mail`, `@openprim/marketing/brevo` and `stripeTax` | `fetch` |
  
  What TypeScript does not show, so search your code for it:
  
  - **`listAudit` with a filter that you build before the call,** such as `const filter = { tenant, limit }`. It throws until you write `tenantId` and `actorId`.
  - **`fetchImpl` in options that you build before the call.** It is not read any more, so the request goes out through the normal `fetch`. Look at your tests first.
  - **The clients of `@openprim/db` with the old options behind the new name.** `pglite({ dataDir })` and `d1(binding, { schema })` compile, but take the object for your tables. Write `pglite(undefined, { dataDir })` and `d1(binding, schema)`.
  - **The `field` of an error.** For a line without a right number of pieces it is `qty`, in `@openprim/tax` and in a marketplace purchase, and `line.qty` in `@openprim/invoicing/documents`.
  - **The `name` of an error.** `SellerSettlementError` is `VendorSettlementError`, and `SellerBindingError` is `VendorBindingError`. Every `code` is the same as before.
  - **A form with a mistake in it.** `defineForm` throws, so a file that has such a form does not load any more.
  - **JavaScript without types.** All words in the table above are ignored under their old name, or refused.
- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [468f53e]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/mail@0.5.0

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
