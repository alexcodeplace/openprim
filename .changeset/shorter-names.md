---
"@openprim/ai": minor
"@openprim/audit": minor
"@openprim/auth-react": minor
"@openprim/billing": minor
"@openprim/cache": minor
"@openprim/commerce-cart-react": minor
"@openprim/commerce-checkout": minor
"@openprim/commerce-marketplace": minor
"@openprim/commerce-marketplace-react": minor
"@openprim/content": minor
"@openprim/db": minor
"@openprim/entitlements": minor
"@openprim/fields-react": minor
"@openprim/forms": minor
"@openprim/i18n-react": minor
"@openprim/invoicing": minor
"@openprim/mail": minor
"@openprim/marketing": minor
"@openprim/notifications": minor
"@openprim/realtime": minor
"@openprim/record-store": minor
"@openprim/tax": minor
"@openprim/tenancy": minor
"@openprim/uploads": minor
"@openprim/auth": patch
"@openprim/comments": patch
"@openprim/fields": patch
"@openprim/i18n-content": patch
"@openprim/inventory": patch
"@openprim/jobs": patch
"@openprim/menus": patch
---

Shorter names, and one word for one thing. What you get from a provider or a database has its name: `resend(key)`, `paypal(options)`, `nodePg(url, schema)`. One secret is an argument of its own, with the options behind it. A store in your database starts with `db`, and stand-ins for tests say what they are.

`resend`, `ses`, `postmark`, `brevo` and `sendgrid` check the message themselves and take `retry`, so `createMail` is only for a provider of your own. `nodePg` takes an address and opens the pool for you, and `db.close()` ends it. `paypal({ sandbox: true, … })` talks to PayPal's test site.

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
