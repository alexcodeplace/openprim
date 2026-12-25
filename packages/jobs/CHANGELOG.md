# @openprim/jobs

## 0.6.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/db@0.5.5

## 0.6.2

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.
- Updated dependencies [b75524c]
  - @openprim/db@0.5.4

## 0.6.1

### Patch Changes

- 69bc953: The README of each of these packages begins with an install line that has everything its first example needs, and the examples of `ai`, `cache` and `realtime` are new.
- 6a201ff: `pushSchema` of `/engine-better-auth`, `/oidc-provider-better-auth`, `@openprim/jobs` and `/outbox` throws when your app already has another table with the same name, such as `session`, `account`, `jobs` or `outbox`. Before, the first sign-in or job failed.
- Updated dependencies [69bc953]
  - @openprim/db@0.5.1

## 0.6.0

### Minor Changes

- e52c577: One way to run jobs: `createJobs`. A job is saved in your own transaction, runs again when it fails, and is kept as failed when it never works. Before, there were four ways in, and a job whose type nobody knew or whose data did not fit counted as done.
  
  ```ts
  const jobs = createJobs({ db, handlers: { 'order.receipt': { schema, run: ({ orderId }, job) => sendReceipt(orderId, job.id) } } })
  
  await db.transaction(async (tx) => {
    await placeOrder(tx, order)
    await jobs.add(tx, 'order.receipt', { orderId })
  })
  await jobs.run() // everything that is due
  ```
  
  New are `jobs.cancel`, `jobs.failed`, `jobs.retry` and `jobs.nextDue`, a time for later with `{ at }`, and D1.
  
  `@openprim/db` is now a dependency of `@openprim/jobs`, so it comes along when you install it.
  
  ## What waits in your tables still runs
  
  - **The table `jobs`:** `jobs.run()` takes what waits there, with the tries that are left. Jobs that an old server was running get 15 more minutes to come to their end there, and then start again. Call `pushSchema(db)` once, or with Drizzle Kit make a migration: the table gets the index `jobs_due_idx` and no other change.
  - **The table `outbox`:** pass `outbox: true` to `createJobs`. It runs every row whose `processed_at` is empty and whose event type has a handler, also when `failed_at` is set. **If you gave a row up yourself, set its `processed_at` before the update.** The job keeps the ID of the row, and the row stays there as processed. Leave the setting on for as long as something still writes there.
  - **Cloudflare Queues:** the messages stay `{ type, payload }`. If you sent `{ outboxId }`, call `jobs.run()` when such a message comes.
  - **The table `job_lease`** is not used any more. You can drop it.
  
  Stop the old servers before you start the new ones, if a job must not run twice. A handler has to bear a second run in any case, because a server can stop in the middle.
  
  ## `@openprim/jobs`
  
  | Before | After |
  | --- | --- |
  | `const registry = createJobRegistry<Env>()`, `registry.register(type, schema, (env, payload) => …)` | `createJobs({ db, handlers: { [type]: { schema, run: (data, job) => … } } })`, or `defineJobs({ [type]: { schema, run } })` for handlers in a file of their own |
  | `registry.dispatch(env, { type, payload })` | `await jobs.add(db, type, payload)`, `await jobs.run()` |
  | `strict: true` | always so: a job that nobody can run has failed |
  | `onTerminalFailure(error, env, job)` | `onError(error, job)`, with `job.final`. It gets every failed try |
  | `idempotency` in `dispatch` | not needed: `jobs.run()` runs a job once, and `jobs.add(db, type, data, { id })` adds it once |
  | `error.code` of a `TerminalJobError` | a `JobRejectedError` with the same codes, `JOB_TYPE_UNKNOWN` and `JOB_PAYLOAD_INVALID` |
  | `JobEnvelope`, `IdempotencyStore`, `QueueMessage`, `QueueBatch` | the same from `@openprim/jobs/cf-queues` |
  | `JobRegistry`, `JobKey`, `DispatchOpts`, `ManyJobsOpts` | removed. `JobHandlers` and `QueuedJobsOptions` take their place |
  
  ## `/db-poll`, `/db-poll/leases` and `/retry` are removed
  
  | Before | After |
  | --- | --- |
  | `pushSchema`, `jobsTable`, `jobsSchema` from `@openprim/jobs/db-poll` | the same from `@openprim/jobs` |
  | `db.insert(jobsTable).values({ type, payload, scheduledFor, maxAttempts })` | `jobs.add(tx, type, data, { at })`, and `tries: maxAttempts` beside `run`. With that, jobs that wait also keep their waiting times, up to a day |
  | `insertRetryJob(tx, { id, type, payload, scheduledFor, maxAttempts })` | `jobs.add(tx, type, data, { id, at })`, which gives you the ID and not the row |
  | `claim(db, { limit })`, your handler, `markJobCompleted(db, id)` or `requeueAfterFailure(db, id, error)` | `jobs.run({ limit })` |
  | `runRetryJob(db, { workerId, leaseSeconds }, handler)` | `jobs.run({ limit: 1 })`, with `maxSeconds` in `createJobs`. Without `limit`, it runs everything that is due |
  | `{ errorCode, retryAt }` as the answer of a handler | `{ again: retryAt }`, which does not use up a try, or throw |
  | `nextRetryWakeAt(db)` | `jobs.nextDue()` |
  | `retryFailedJob(tx, { jobId, expectedAttempts })` | `jobs.retry(jobId)`, which gives 5 more tries and not one |
  | `pushJobLeasesSchema`, `jobLeasesTable`, `leasedJobsSchema`, `LeasedJobsSchema` | removed, with the table |
  | `claimJobLeases`, `renewJobLease`, `completeLeasedJob`, `failLeasedJob`, `recoverExpiredJobLeases` | `jobs.run()`. A job whose server stopped starts again when `maxSeconds` are over |
  | `JobLeaseError`, `isJobLeaseError`, `JobLeaseErrorCode` | removed |
  | `JobRow`, `NewJobRow`, `JobLease`, `JobLeaseTarget`, `LeasedJob`, `ClaimJobLeasesInput`, `RecoverJobLeasesInput`, `RetryFailedJobInput`, `RetryJobInput`, `RetryJobWorker`, `RetryJobFailure`, `RetryJobRun` | removed. A row is `typeof jobsTable.$inferSelect` |
  
  ## `@openprim/jobs/outbox`
  
  | Before | After |
  | --- | --- |
  | `insertOutboxRow(tx, { aggregateType, aggregateId, eventType, payload })` | `jobs.add(tx, eventType, payload)`. The old call stays for packages that still write there |
  | `enqueueOutbox(queue, row.id)` | `context.waitUntil(jobs.run())` |
  | `dispatchOutboxRow(registry, db, row, env, options)` | `createJobs({ db, handlers, outbox: true }).run()` |
  | `OutboxRow`, `NewOutboxRow` | `typeof outboxTable.$inferSelect`, `typeof outboxTable.$inferInsert` |
  
  ## `@openprim/jobs/cf-queues`
  
  | Before | After |
  | --- | --- |
  | `consume(registry, batch, env, options)` | `consume(handlers, batch, options)` |
  | A message whose type nobody knows or whose data does not fit was acknowledged | It goes back to the queue, and at the limit into the dead-letter queue. Give your queue one |
  | `onTerminalFailure`, `strict` | `onError`, as above |
  | `idempotency.key` as one text for all | a function of the job and its ID, such as `(job, id) => id`. If you made a different text for each call, return the same text, and the keys in your store stay valid |
  | `enqueue(queue, body)` | `queue.send(body)` |
  | `resolveQueue(bindings, name)`, `QueueBinding`, `QueueBindings` | `bindings[name]` |
  
  ## `@openprim/jobs/do-runner`
  
  | Before | After |
  | --- | --- |
  | `new JobRunnerDO(storage, registry, env, options)` with `pullNext` and `hasBacklog` switched off for jobs in the database | `new JobRunnerDO(storage, jobs)` runs what is due and wakes for the next one. No class of your own needed |
  | `super(storage, registry, env, options)` for a queue of your own | `super(storage, handlers, options)` |
  | `class X extends JobRunnerDO<Env>`, `this.env`, `this.registry`, `this.dispatchOpts` | `class X extends JobRunnerDO`, and what you keep yourself |
  | `pullNext()` gives `{ type, payload }` | `{ id, type, payload, attempt? }` |
  | A job whose type nobody knows or whose data does not fit was over | `alarm()` throws, as for a handler that throws |
  
  `/wake` stays as it is.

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
- Updated dependencies [8695031]
- Updated dependencies [d306041]
- Updated dependencies [85297d9]
- Updated dependencies [d46a863]
- Updated dependencies [ec20322]
- Updated dependencies [ed8b69f]
- Updated dependencies [064afb1]
- Updated dependencies [e09e69c]
- Updated dependencies [8d5772a]
- Updated dependencies [3d6782b]
- Updated dependencies [7d1405f]
- Updated dependencies [468f53e]
- Updated dependencies [8c5ba5a]
  - @openprim/db@0.5.0

## 0.5.0

### Minor Changes

- 90e39ce: Every job runs, and jobs that are skipped or that nobody can run can be seen.
  
  - **If you pass a text as the `key` of `idempotency` to `consume`, `dispatchOutboxRow` or `JobRunnerDO`, change it to a function of the job**, such as `(job) => 'mail:' + (job.payload as Mail).orderId`. TypeScript asks for it. The text was one key for all jobs, so only the first one ran and the others were taken as done. If you made a different text for each call, return the same text from the function, and the keys in your store stay valid.
  - Plain JavaScript can still pass a text and gets a warning in the log. `consume` and `dispatchOutboxRow` add the ID of the message or the row to it: each one runs, and one that comes again is skipped, but the same job with another ID is not. `JobRunnerDO` has no ID to add and runs every job.
  - The function gets the payload as the schema returns it. With `consume` and `dispatchOutboxRow` it gets the ID as its second argument. `dispatch` runs one job per call and takes a text or a function.
  - The log names each job that is skipped or fails, by its type and the ID of the message or the row. With `dispatch`, give the ID in the new option `id`. `consume` also logs a handler that throws, and `enqueueOutbox` a row that did not reach the queue. Payloads, keys and error messages stay out of these lines, because they can hold personal data. What the schema said about a payload is in `error.cause` of `onTerminalFailure`, and no longer in the log.
  - `onTerminalFailure` also gets the jobs with an unknown type or a payload that the schema refuses. `error.code` is `JOB_TYPE_UNKNOWN` or `JOB_PAYLOAD_INVALID`. If you have such a function, make sure that it can bear a payload that nobody has checked. These jobs are still acknowledged.
  - `strict: true` also throws for a payload that the schema refuses. It did so only for an unknown type. The job is logged before. The README says how to end the attempts in a queue, in the outbox and in `JobRunnerDO`.
  - `enqueueOutbox` returns a promise that never rejects. On Workers, pass it to `waitUntil`, because the sending can be cut off when the request ends.
  - A schema that answers `{ value, issues: undefined }` accepts the payload.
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

## 0.4.0

### Minor Changes

- 62793f9: Installing `@openprim/jobs` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/db-poll`, `/db-poll/leases`, `/outbox` or `/retry`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.
  
  Without an active transaction, the functions of `/db-poll/leases` and `/retry` throw their own copy of `TransactionCapabilityError`. Recognize it with `isTransactionCapabilityError(error)` or `error.code === 'transaction-capability'`, because `instanceof` with the class from `@openprim/db` is now false.

## 0.3.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.3.1

### Patch Changes

- 4c833f6: Installs `@standard-schema/spec` along with the package, so its types resolve in your project.
- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.3.0

### Minor Changes

- 8d02d45: `@openprim/jobs/do-runner`: a `JobRunnerDO` can set how long it may wait while nothing is ready. Override the new `maxIdleDelayMs()`, and the default `nextDueAt()` doubles its delay from `REARM_DELAY_MS` (1.5 s) up to that limit for each tick in a row that found nothing; a tick that found work, or that threw, goes back to 1.5 s. The limit is also how late a job scheduled for later can start, so it depends on the jobs: a minute can suit jobs scheduled to the minute, not jobs scheduled to the second. **Runners that do not set it are unchanged**: they tick every 1.5 s while `hasBacklog()` is true. Overriding `nextDueAt()` with the earliest due time stays exact.
  
  With a limit above 1.5 s, `nudge()` without an argument brings a backed-off alarm forward to now, also on a fresh instance after an eviction, but never closer than 1.5 s after the last tick, so a `nudge()` on every request wakes the runner no more often than before. If the alarm it moves was set by `nudge(at)`, its time is remembered in memory and armed again.
  
  `@openprim/notifications-react`: `useNotifications({ pollMs })` no longer polls from a hidden tab. A poll that comes due while the tab is hidden is sent once when the tab is visible again, and polling continues every `pollMs` from there. A poll that comes due while the last one is unanswered is skipped, so there is never more than one poll request at a time. In a visible tab the schedule is unchanged. A client whose `unreadCount()` throws synchronously now sets `error` instead of raising an uncaught exception.
- ea5991c: Add `@openprim/jobs/wake`: pure functions that decide when a job runner or an alarm wakes next. `nextWakeAt` takes a report from each source of work (`active`, `scheduled` with `dueAt`, `empty`, or `undefined` when the source cannot say) and returns the next wake in epoch milliseconds, or null when every source is empty, so an idle `JobRunnerDO` sets no alarm and a job due in an hour causes one wake. An optional `maxIdleMs` adds a safety wake for an idle owner. `heldRetryDelayMs` spaces out the checks of blocked work: the wait doubles between `baseMs` and `maxMs` without a stored counter and never passes the deadline. `retryGate` keeps a stored retry from running early, or waiting longer, when a shared alarm wakes for other work. Invalid input throws `JobWakeError` (`JOB_WAKE_INVALID_INPUT`, structural guard `isJobWakeError`). Existing entrypoints are unchanged.

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0

## 0.2.0

### Minor Changes

- a6d86c2: `JobRunnerDO`: `nudge(at)` makes sure an alarm is pending no later than `at`, and `alarm()` re-arms at the new overridable
  `nextDueAt()` (default unchanged: `REARM_DELAY_MS` from now while any backlog remains). A runner whose backlog holds work due
  later returns its earliest due time and sleeps until then, instead of waking every `REARM_DELAY_MS` to find nothing due.
- a84e4be: Add `@openprim/jobs/retry` for transactional job insertion, fenced attempts, and event-driven
  wakes. A handler can persist an explicit retry deadline or use the existing attempt-based backoff.
  The next wake is the earliest pending deadline or lease expiry.

### Patch Changes

- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.1.0

#### Minor Changes

- 0aefe5a: Add deliberate bounded retry of a terminal original leased job, preserving its payload, attempt history and native worker fencing.
- 5baae38: Add optional database job leases over the existing poller, with stale-owner fencing, monotone renewal and bounded native crash recovery.

#### Patch Changes

- `db` (0.6.1)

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

- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.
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
