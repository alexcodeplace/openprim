# @openprim/ai

## 0.3.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.

## 0.3.2

### Patch Changes

- f304741: `google('')` throws at once, as `anthropic` and `openaiCompat` do. With a `createClient` of your own, the key can be empty.
- 69bc953: The README of each of these packages begins with an install line that has everything its first example needs, and the examples of `ai`, `cache` and `realtime` are new.

## 0.3.1

### Patch Changes

- 46962c6: Requests to Anthropic, OpenAI-compatible providers, Brevo, SendGrid and Twilio no longer follow a redirect, so your key and what you send go to the provider alone.
  
  If the `baseUrl` you pass to `openaiCompat` or `anthropic` redirects, for example from `http` to `https`, set it to the final address. Until then each call throws a `FatalError` that says so.

## 0.3.0

### Minor Changes

- d0dd3ec: There is no global list of providers any more. Make the adapter with your credentials, and pass it to what uses it.
  
  | Before | After |
  |---|---|
  | `setAdapterFactories({ 'openai-compat': makeOpenAiCompatAdapter })`, then `getAdapter('openai-compat', { apiKey })` | `openaiCompat(apiKey)` from `@openprim/ai/openai-compat` |
  | the same with `anthropic` | `anthropic(apiKey)` from `@openprim/ai/anthropic` |
  | `registerGoogleAdapter()` from `@openprim/ai/google`, then `getAdapter('google', { apiKey })` | `google(apiKey)` from `@openprim/ai/google` |
  | `setAdapterFactories({ 'vercel-evaluation': makeVercelEvaluationAdapter }, 'evaluate')`, then `getAdapter('vercel-evaluation', { apiKey, models }, 'evaluate')` | `vercelEvaluation({ apiKey, models })` from `@openprim/ai/vercel-evaluation` |
  | the same with `systemone-evaluation` | `systemOneEvaluation({ provider, endpoint, apiKey, models })` from `@openprim/ai/systemone-evaluation` |
  | the types `AIProvider`, `AIAdapterFactory`, `AIAdapterFactories`, `AIEvaluationProvider`, `AIEvaluationAdapterFactory`, `AIEvaluationAdapterFactories`, `AIOperation` | gone |
  
  When OpenAI-compatible providers or Anthropic can't be reached, their adapters throw a `TransientError` with the reason `network`, as the one for Google does. So `executeWithFallback` asks the next provider. An address or a key that can't be sent is a `FatalError`, and an abort by the caller comes through as it is.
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

- 382e670: `readBoundedBytes` and `readBoundedText` from `@openprim/util/outbound-fetch` say with a code of `OutboundFetchError` why there is no answer. `retryable` says whether another try is worth it.
  
  | Before | After |
  |---|---|
  | `error instanceof TypeError` for a body that is no UTF-8, from `readBoundedText(response)` | `isOutboundFetchError(error) && error.code === 'invalid_text'`, with `retryable: false` |
  | the stream's own error when the connection breaks off, from `readBoundedBytes(response)` and `readBoundedText(response)` | `isOutboundFetchError(error) && error.code === 'network'`, with `retryable: true` and the stream's own error in `error.cause` |
  
  If you have a `switch` or a `Record` over `OutboundFetchErrorCode`, add `invalid_text`.
  
  The `signal` that you give to `outboundFetch` also ends the reading of the answer with the code `canceled`, so `readBoundedBytes` and `readBoundedText` don't need it again.
  
  In `@openprim/marketing/brevo`, a key that no request can carry is a `MarketingProviderError` with `retryable: false`, before anything is sent.
  
  In `@openprim/ai/google`, an answer that breaks off is a `TransientError` with the reason `network`, as with the other providers. So `executeWithFallback` asks the next one.

## 0.2.4

### Patch Changes

- 4a081aa: `@openprim/notifications`: `notify` can send two equal events that arrive at the same moment once.
  
  - **Add `claim` and `release` to your `DedupStore` for that.** `claim` reserves an event before it is sent, and `release` gives it back when the send fails. The README has a store for Postgres that you can copy. A store with `seen` and `mark` alone works as before.
  - With `claim`, the second call gets `status: 'failed'` with `code: 'in_progress'` and `retryable: true` while the first one is sending. Another try gets `deduped`, or sends the event if the first call failed.
  - An event that went out is reported as `sent`, also when `mark` fails afterwards. You find a warning in the log then, without the recipient.
  
  `@openprim/tenancy`:
  
  - Whoever creates a team with `createMemoryTenancyStore` is its first member, with the role `owner`, and gets what that role allows. If you add the owner yourself, that still works and sets the role. If your roles have another name for it, pass `{ ownerRole: 'OWNER' }`. A test that counts the members of a new team finds one more.
  - `createTenant` throws for an empty `ownerId`, in that store and in `dbTenants`.
  - If you wrote a `TenancyStore` of your own, let `createTenant` save the owner as an active member and refuse an empty `ownerId`, and put a unique index on the slug.
  
  `@openprim/util`: `outboundFetch` has a new error code, `invalid_request`, for an address or a header that can not be sent. It is not retryable and has no `cause`. If you list all codes, add it. `readBoundedBytes` always rejects with `canceled` when its signal is aborted. The README says which addresses `outboundFetch` is for.
  
  `@openprim/ai` and `@openprim/mail`: the Google and Resend adapters don't call a request that can not be sent temporary, so it is not tried again.

## 0.2.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.2.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.

## 0.2.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.

## 0.2.0

### Minor Changes

- 3c593b9: The Google adapter implements `listModels()`: it reads every page of `models.list` (`GET /v1beta/models`, `pageSize=1000`, at most 20 pages) with the key in the `x-goog-api-key` header and returns the models that support `generateContent`, by id without the `models/` prefix, labelled with their display name and `capabilities.generate: true`. When the 20th page still names a next page it rejects with the new `ModelListTruncatedError` (`code: 'model_list_truncated'`, structural guard `isModelListTruncatedError`) instead of returning a partial list. Other failures are typed as for generation (`AuthError` for 401/403 or a malformed key, `QuotaExhaustedError`, `RateLimitError`, `TransientError` for 5xx and network failures, `FatalError` for other statuses, `GenerationResponseError` for a malformed page). An injected `createClient` client may provide `models.list`; without it `listModels()` rejects with `GenerationControlError('unsupported_capability')`.
  
  `@openprim/i18n-translator` adds `translateTexts`: the same prompt and parsing as `translateEntity`, with no storage. The host passes the source texts and its own `fallbackChain` (required; the compatibility default models are never used) and gets every key back as an own property, including keys such as `__proto__`; provider errors are rethrown rather than recorded, and an answer that is not the fields' JSON rejects with `GenerationResponseError`. `translateEntity` reads source fields and parsed translations as own properties only, so a requested `constructor` field the source lacks is skipped rather than translated from `Object.prototype`.
- cd02914: `ModelOption` gains optional `output` (`ModelOutput`: `'text' | 'image' | 'audio' | 'other' | 'unknown'`) and `systemInstruction` (`ModelCapability`: `'yes' | 'no' | 'unknown'`) fields, and `AIAdapter.listModels` takes optional `ListModelsOptions` (`{ output?, systemInstruction? }`), each field a filter. The Google adapter sets both fields on every model with the new `classifyGoogleModel({ id, displayName, description })` (exported from `@openprim/ai/google`). It is best effort, from rules on the id and display name read as words: `tts`, `audio`, `live` → audio; `image`, `imagen`, `nano-banana` → image; `robotics`, `computer-use`, video families, `embedding`, `transcribe`, `decision` → other; the `gemini`, `gemma` and `learnlm` families → text. Description phrases that name an output count too (read up to 2000 characters on both paths). A model with no evidence is `'unknown'` on both counts, never text. `systemInstruction` is `'no'` for Gemma, `'yes'` for Gemini and LearnLM text models, and `'unknown'` otherwise. The strict match `listModels({ output: 'text', systemInstruction: 'yes' })` returns only known text models that take a system instruction and excludes unknown ones. Without options the list holds the same models as before, each now with the two extra fields, so a consumer comparing whole objects sees them.
- 2ed560c: Typed AI errors say why a call failed. `AIError` gains an optional `failure: ProviderFailure` (`reason`: `key_invalid`, `permission_denied`, `billing`, `quota`, `rate_limit`, `model_not_found`, `blocked`, `empty`, `truncated`, `invalid_json`, `invalid_response`, `timeout`, `network`, `unavailable`, `bad_request` or `unknown`; and when known the HTTP status, the provider's status word and its machine reason, each a closed value (`PROVIDER_STATUSES`, `PROVIDER_DETAIL_REASONS`, `OTHER` for an unknown one), kept by `providerFailureOf`; never the provider's message, which can repeat the prompt, and never the key). The Google adapter sets it on every error, from Google's error answer: a 402 "prepayment credits are depleted" is `billing`, a 403 `SERVICE_DISABLED` or restricted key is `permission_denied`, a 404 is `model_not_found`, and so on. Error classes, messages and retryability are unchanged. The Google text call `call` now rejects a reply with no text that the safety filters blocked with `GenerationResponseError` (`blocked`) instead of returning empty content. `withTimeout` marks its `TransientError` `timeout`. `translateTexts` says why an answer could not be used: `blocked`, `empty`, `truncated` or `invalid_json`.
- 6b0b58f: `withRetry` / `callWithRetry` try a passing failure again (`unavailable`, `network`, `timeout`; `quota` and `rate_limit` when the provider asked for a short wait) within one budget. Before every try, the first included, the cancel (`RetryPolicy.signal`, or the request's `signal` through `withRetry`) and the time left are checked: no call starts once the caller has cancelled or less than `minAttemptMs` is left, so a zero budget makes no call. The wait between tries is cancellable and is checked again after it ends. Google failures carry `retryAfterMs`, the wait Google asked for. The caller's deadline (`RetryPolicy.deadlineMs`, or the request's `deadlineMs` through `withRetry`) bounds the whole operation with the budget, the earlier of the two; a `withRetry` adapter supports deadlines whatever the inner adapter does.

### Patch Changes

- 8567d13: Add `@openprim/util/outbound-fetch`: one outbound request with `redirect: 'manual'` (Cloudflare Workers refuse `redirect: 'error'` with a TypeError before any request), any 3xx or opaque redirect turned into `OutboundFetchError('redirect')` without following it, an optional request deadline (ended when the response arrives) and caller signal, bounded body reads with their own deadline (`remainingMs` gives what is left of a budget), deadlines that hold against a transport ignoring its signal and are refused above 2^31 - 1 ms (`OUTBOUND_MAX_TIMEOUT_MS`), typed `network` / `deadline` / `canceled` failures, an injectable fetch, and bounded body reads (16 MiB by default). The Google adapter (models.list and generateContent), the Resend adapter, the PayPal payout, subscription and refund requests and the Morning document reader now send through it, so they work inside Workers; before, every one of their requests failed there. The Google adapter also maps an HTTP 400 naming an invalid key (reason `API_KEY_INVALID` or "API key not valid") to `AuthError`, and a redirect to `FatalError`. A redirect answer to Resend is a non-retryable `MailProviderError`.

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.6.0

#### Minor Changes

- 9e25c85: Add opt-in JSON generation capability admission and Google MIME mapping, with sanitized invalid-JSON response rejection. Host schema validation remains separate.

### 0.5.0

#### Minor Changes

- c841ac2: Use the official Google generateContent REST API inside the existing AI adapter without a Google SDK peer. Preserve text/image mapping, rich response validation, cancellation, deadlines and sanitized errors, with one bounded HTTP request and offline transport conformance tests.

### 0.4.0

#### Minor Changes

- 095e0bd: Add optional generation cancellation/deadlines and a rich response operation with truthful completion, safety, model provenance and nullable usage metadata. Preserve legacy call types, reject unknown legacy usage safely, and retain raw reasoning, total, cache and tool token observations without claiming billing completeness.
  
  Qualify the Google generation adapter against the real `@google/genai@2.18.0` transport and pin that peer version to enforce cancellation across asynchronous preprocessing. Earlier SDK versions must be upgraded before using these generation controls.

### 0.3.0

#### Minor Changes

- 6fabbe2: Harden shared evaluation policy and explicit Cloudflare REST transport. Add the privacy-safe comments decision bridge, bounded classifier control and atomic snapshot reclassification. Remove the pre-1.0 AiClassifyClient/aiModerator exports in favor of the shared evaluation adapter.

### 0.2.1

#### Patch Changes

- 867edd1: Use portable manual redirect handling for native System One and Vercel evaluation requests. Redirect responses remain typed nonretryable failures, with body cancellation and no credential forwarding or hidden second request.

### 0.2.0

#### Minor Changes

- f1aa475: Add a model-independent native System One evaluation adapter with Noul normalization, explicit trusted host configuration and shared bounded response/cancellation machinery. Model admission, credentials, quotas and funding remain host-owned.

### 0.1.0

#### Minor Changes

- 85b4586: Add model-independent structured evaluation contracts, strict bounded input/result validation, capability metadata and operation-aware dispatch through the existing adapter registry. Keep generation and evaluation separate, with raw token-only usage.
  
  Provide a single model-independent Vercel evaluation protocol adapter and an evaluation double through the existing mock subpath. Validate full probability distributions, preserve missing confidence/usage, reject fallback routing, and abort the real transport on cancellation or deadline without automatic retries.

### 0.0.2

#### Patch Changes

- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
