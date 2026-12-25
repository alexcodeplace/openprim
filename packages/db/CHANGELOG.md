# @openprim/db

## 0.5.5

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/util@0.8.2

## 0.5.4

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.
- Updated dependencies [b75524c]
  - @openprim/util@0.8.1

## 0.5.3

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0

## 0.5.2

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0

## 0.5.1

### Patch Changes

- 69bc953: The README of each of these packages begins with an install line that has everything its first example needs, and the examples of `ai`, `cache` and `realtime` are new.
- Updated dependencies [338591b]
- Updated dependencies [69bc953]
  - @openprim/util@0.6.1

## 0.5.0

### Minor Changes

- 2cbe0b6: A health page in one line. `handleHealth` answers with 200, or with 503 when something is down:
  
  ```ts
  app.get('/health', () => handleHealth([dbHealth(db), cacheHealth(cache)]))
  ```
  
  A check of your own only has to throw when something is wrong. One that takes longer than 5 seconds is down, so the page answers also when the database hangs. `dbHealth` works on D1 too, and `cacheHealth` on Cloudflare KV.
  
  | Before | After |
  | --- | --- |
  | `import { healthCheck } from '@openprim/db/health'` | `import { dbHealth } from '@openprim/db/health'` |
  | `healthCheck(db, { name: 'primary' })` | `dbHealth(db, 'primary')` |
  | `import { healthCheck } from '@openprim/cache/health'` | `import { cacheHealth } from '@openprim/cache/health'` |
  | `healthCheck(backend, { name, key, ttlSeconds })` | `cacheHealth(cache, name)`, with the finished cache. It takes a new key each time and keeps it for 60 seconds at most |
  | `await healthCheck(db).check()`, which gave the result | `(await aggregateHealth([dbHealth(db)])).checks[0]` |
  | `{ name: 'mail', check: async () => ({ name: 'mail', status: 'ok' }) }` | `{ name: 'mail', check: async () => { await ping() } }`, or return `{ status, detail }` |
  | Your own `Response` around `aggregateHealth` | `handleHealth(checks)` |
  | `detail` was `query failed` or `probe failed` | `check failed`, or `no answer in time` |
  | `DbHealthOptions`, `CacheHealthOptions` | removed |
- 8695031: A change that takes more than one statement is saved as a whole: in a transaction on Postgres, in one batch on D1. A Postgres client that has no transactions is refused with a clear error, before anything is written.
  
  | Before | After |
  |---|---|
  | `drizzle(neon(url), { schema })` from `drizzle-orm/neon-http`, for changes in `@openprim/comments` and `@openprim/menus` | `neon(url, schema)` from `@openprim/db/neon` |
  | the same for changes in `@openprim/content` and `@openprim/fields`, for `deleteSubmission` with `onChange`, and for the default language in `@openprim/i18n-content` | the same |
  
  The versions and autosaves of an entry, and previews and backups of field definitions, need such a client for reading too. All other reading works without transactions.
  
  `importContent` with `mode: 'merge'` still saves entry by entry, so that a long import does not hold up others. When it stops halfway, run it again.
  
  Any other Drizzle client works as it is, or through `fromDrizzle(client)` from `@openprim/db`. Update these packages and `@openprim/db` together.
- d306041: Reading and deleting the messages of a form asks who does it, with the rights `forms.read` and `forms.delete`. Update `@openprim/forms` and `@openprim/db` together.
  
  | Before | After |
  |---|---|
  | `createDbSubmissionStore(db).list(formId, options)` | `listSubmissions(db, actor, formId, options)` from `@openprim/forms/store` |
  | `createDbSubmissionStore(db).get(formId, id)` | `getSubmission(db, actor, formId, id)` |
  | `createDbSubmissionStore(db).delete(formId, id)` | `deleteSubmission(db, actor, formId, id, { onChange })` |
  | a `SubmissionStore` of your own has `record`, `get`, `list` and `delete` | it only has `record` |
  | `nextCursor` is `undefined` at the end of a list | it is `null`, also in what your `SubmissionClient.list` gives to `@openprim/forms-react` |
  | a date as the `cursor` | the `nextCursor` of the page before |
  | `verifyRenderToken` from `@openprim/forms/antispam` | gone. `checkAntiSpam`, `recordSubmission` and `receiveForm` check the token |
  | `SubmissionClient.get` in `@openprim/forms-react` | gone, no part ever called it |
  
  `actor` is `{ userId, capabilities }`, which `auth.require` gives you.
- 85297d9: `cursorAfter`, `readCursor`, `exactTime` and `olderThan` from `@openprim/db` make a list with a next page for Postgres. Every row comes once, also when many were made at the same moment, and an index finds each page. A text that is no cursor gives null.
- d46a863: `@openprim/billing` and `@openprim/commerce-marketplace` use the new names in `@openprim/db` and `@openprim/util`. **Update `@openprim/db` and `@openprim/util` together with them.** Hashes that are saved, such as those of pickup proofs and of long webhook claims, stay valid.
  
  While servers of the earlier version still run, `applyVendor` doesn't wait for an application of the same user on one of them. Nobody becomes a seller twice, because the table allows one for each user: the second call fails, and can be repeated.
- ec20322: `lock(tx, name)` from `@openprim/db/locking` lets one transaction after the other do the same work, by a name that you choose. It is held until the transaction ends.
  
  | Before | After |
  | --- | --- |
  | `await withAdvisoryLock(tx, 7040123n, async () => { … }, 'postgres')` | ``await lock(tx, `invoice-number:${shopId}`)``, and then your own code |
  | ``await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 0))`)`` | `await lock(tx, name)`, the same lock |
  | `withAdvisoryLock` outside of a transaction, where it ended at once | `lock` throws `TransactionCapabilityError`. Call it inside `db.transaction` and pass `tx` |
  
  `withAdvisoryLock` is removed. On SQLite it did nothing, so there you only leave it out.
  
  A number and a name are two different locks. So while old and new servers run at the same time, one with `withAdvisoryLock` and one with `lock` do not wait for each other. If that must not happen, stop the old servers first.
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
- 064afb1: Every limit is asked in the same way, the way of Cloudflare's rate limiter: `limit({ key })` gives `{ success }`. So `rateLimit: env.CODE_LIMITER` fits as it is.
  
  New in `@openprim/db/rate-limit`: `dbRateLimit(db, { name, limit, seconds })` counts in your Postgres or D1, together for all servers. Call `pushSchema(db)` once, or with Drizzle Kit export `rateLimits` from your schema file. The table is called `rate_limit_counts`.
  
  ## `createOtpEmail` from `@openprim/auth/otp-email`
  
  | Before | After |
  | --- | --- |
  | `rateLimit: async (email) => true` when the address may have another code | `rateLimit: { limit: async ({ key }) => ({ success: true }) }`, or `dbRateLimit(db, { name: 'code', limit: 3, seconds: 600 })` |
  | The function got the address | `key` is `auth:code:` and the address |
- e09e69c: `writeOnce(db, { lock }, plan)` from `@openprim/db/one-write` reads, decides and writes as one step, on Postgres and on D1. On Postgres, calls with the same `lock` take turns. On D1, the writes go as one batch that first checks what the plan has read, and when that changed, the plan is made again.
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
- 3d6782b: `readTogether(db, read)` from `@openprim/db/one-write` reads several things as they were at one moment, on Postgres and on D1. Without transactions for reading, D1 reads until two readings are the same, and throws `ChangedWhileReadingError` when others change something every time.
- 7d1405f: `together(db, async (db) => { … })` from `@openprim/db/one-write` saves everything that is called in it, or nothing. On Postgres it is a transaction. On D1, the changes of all calls go in one batch, each with its own checks. When one of them does not fit, nothing is saved, and the error says which write it was.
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

### Patch Changes

- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0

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
