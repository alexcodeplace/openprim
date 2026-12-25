# @openprim/auth-react

## 0.3.4

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/auth@0.8.2
  - @openprim/util@0.8.2

## 0.3.3

### Patch Changes

- Updated dependencies [82d904d]
- Updated dependencies [f10dcf3]
  - @openprim/util@0.8.0
  - @openprim/auth@0.8.0

## 0.3.2

### Patch Changes

- Updated dependencies [21ca1b2]
  - @openprim/auth@0.7.0

## 0.3.1

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/auth@0.6.2

## 0.3.0

### Minor Changes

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

### Patch Changes

- 0ceb76b: Ask your own routes, and show what they answer. `httpJson('/api')` sends and reads JSON and throws one kind of error, with a text for people. `@openprim/util/react` has three hooks: `useLoad` loads something, `useList` loads a list page by page, and `useCall` runs something and says that it runs.
  
  An error shows up once: in the `error` of `useCall` and `useList` when your screen uses it, and otherwise at whoever waits for the call, such as a `Button`.
  
  What is on the screen always belongs to what you asked for. The old data stays while you load the same again, and goes at once when you ask for something else, such as another ID or filter. `{ keepData: true }` keeps it while the new one loads.
  
  ```tsx
  const api = httpJson('/api')
  const { items, hasMore, loadMore } = useList(({ cursor }) => api.get<Page<Order>>('/orders', { query: { cursor } }))
  ```
- dd18b5e: An error of `useSignIn`, `useSignOut`, `useSignUp`, `usePasswordReset`, `useFormSubmit` and `useSubmissions` shows up once: in `error` when your screen uses it, and otherwise at the `Button` or `Form` that waits for the call, or in the browser's own report. Give `useSubmissions` a client that is made once, outside your components.
- 5036e4d: `can` and `assertCan` take `capabilities` as a list or as a set. Anything else, such as one text, gives no right. `RequireCapability` shows its children only for a list, too.
  
  | Before | After |
  | --- | --- |
  | `Actor['capabilities']` is `readonly string[]` | `readonly string[] \| ReadonlySet<string>` |
  | `actor.capabilities.includes('orders.manage')` on an `Actor` | `can(actor, 'orders.manage')` from `@openprim/util/actor` |
  
  The user of `auth.require` and the actor of `createTenancy` still have a list.
- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [7d72d62]
- Updated dependencies [fa8c2af]
- Updated dependencies [84a90de]
- Updated dependencies [d62cb13]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [ed8b69f]
- Updated dependencies [6ec604a]
- Updated dependencies [6e415ff]
- Updated dependencies [064afb1]
- Updated dependencies [8d5772a]
- Updated dependencies [05b6517]
- Updated dependencies [468f53e]
- Updated dependencies [560168d]
- Updated dependencies [c48073f]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/auth@0.6.0

## 0.2.0

### Minor Changes

- 823ded4: `<AuthProvider client={client} initialUser={user}>` starts with the user that your server already found, or with `null` for nobody. The page then doesn't ask again. Without `initialUser` everything stays as it was.

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [44933dc]
- Updated dependencies [de82835]
- Updated dependencies [62556e9]
- Updated dependencies [99867f1]
- Updated dependencies [0df6dea]
- Updated dependencies [84a5aea]
- Updated dependencies [37b7830]
- Updated dependencies [b30196f]
  - @openprim/auth@0.5.0

## 0.1.6

### Patch Changes

- Updated dependencies [62793f9]
  - @openprim/auth@0.4.0

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/auth@0.3.1

## 0.1.3

### Patch Changes

- Updated dependencies
  - @openprim/auth@0.3.0

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/auth@0.2.2

## 0.1.1

### Patch Changes

- Updated dependencies [1a8e0c5]
- Updated dependencies [25ae393]
- Updated dependencies [27e6691]
- Updated dependencies [11b440b]
- Updated dependencies [a92289a]
  - @openprim/auth@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.11

#### Patch Changes

- Updated dependencies [426aad4]
  - `auth` (0.11.0)

### 0.0.10

#### Patch Changes

- Updated dependencies [18203fd]
- Updated dependencies [18203fd]
  - `auth` (0.10.0)

### 0.0.9

#### Patch Changes

- Updated dependencies [b9e6de9]
  - `auth` (0.9.0)

### 0.0.8

#### Patch Changes

- Updated dependencies [d8dc966]
  - `auth` (0.8.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [5f61547]
  - `auth` (0.7.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [a437c52]
  - `auth` (0.6.0)

### 0.0.5

#### Patch Changes

- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
  - `auth` (0.5.0)

### 0.0.4

#### Patch Changes

- Updated dependencies [541e5a3]
  - `auth` (0.4.0)

### 0.0.3

#### Patch Changes

- Updated dependencies [76bb92b]
  - `auth` (0.3.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [235a365]
  - `auth` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [5373160]
  - `auth` (0.1.0)
