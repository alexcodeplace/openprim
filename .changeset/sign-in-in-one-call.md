---
"@openprim/auth": minor
"@openprim/auth-react": minor
---

Signing in, staying signed in and signing out are one call each. `createCustomAuth` sets the cookies, renews a session, knows what each role may do, and refuses a change that comes from another website.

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

`answer` is the `Headers` of your response. Send it with every response, also with an error: `errorResponse(error, texts, { answer })`. It can hold the cookies of a renewed session, and a browser that misses them comes back with an old one, which ends all sessions of the user.

**Nothing that you have stored changes.** Users, passwords, sessions and keys go on, and so do the tokens in the cookies.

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
| `rateLimit` also asked for `auth.refresh` | only before a password is looked at. With `getIp`, it counts by visitor, too |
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
| `rateLimit: async (scope, email) => ({ allowed })` | `rateLimit: { limit: async ({ key }) => ({ success }) }` and `getIp` |
| `engine.setPassword`, `engine.verifyPassword`, which only threw | removed |
| `BetterAuthEngineConfig`, `BetterAuthRuntime`, `BetterAuthOidcRuntime` | `BetterAuthConfig`, `BetterAuth`, `BetterAuthOidc` |

## `@openprim/auth-react`

| Before | After |
| --- | --- |
| `<RequireRole role="editor" hierarchy={['viewer', 'editor', 'admin']}>` | `<RequireRole role="editor">`: `user.roles` from `auth.getSession` has all lower ones, too |
