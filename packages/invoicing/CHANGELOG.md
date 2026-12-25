# @openprim/invoicing

## 0.3.4

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/db@0.5.5

## 0.3.3

### Patch Changes

- @openprim/db@0.5.3

## 0.3.2

### Patch Changes

- @openprim/db@0.5.2

## 0.3.1

### Patch Changes

- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- 9680577: Several servers can start at the same moment and all call `pushSchema`, or the other installers such as `pushAccountsSchema`. They create the tables one after the other. Inside a transaction of yours, the other servers wait until it has ended, so give every installer in it that transaction and not your `db`.
- Updated dependencies [69bc953]
  - @openprim/db@0.5.1

## 0.3.0

### Minor Changes

- b8538e2: `@openprim/invoicing` makes the table that `issueInvoice` needs: `pushSchema(db)`, or `invoicingSchema` for Drizzle's migrations. If you made `invoice_document` yourself, it keeps its rows. `pushSchema` adds the columns that are missing, and throws when the table doesn't fit: `idempotency_key` has to be unique.
- a6eb4cd: The credentials that `connectInvoiceIssuer` keeps are saved with the name of their key and bound to their connection, as `createSecretBox` of `@openprim/util/crypto` does it. **The ones that you have stay readable with the same keys.**
  
  **Run `pushSchema(db)` once before you deploy.** The table `invoice_issuer_connection` gets the check `invoice_issuer_secret_check` in place of `invoice_issuer_envelope_check`, which refuses the new texts. No row changes. With Drizzle Kit, make a migration: it does the same.
  
  An earlier version can't read what this one saves, so don't let both connect issuers at the same time.
- 89294c9: Every list gives `{ items, nextCursor }`, and the cursor is a text that you can put into a link. Pass it back as `cursor` for the next page. It is null at the end, and null or nothing as `cursor` is the first page.
  
  | Before | After |
  | --- | --- |
  | `listProducts(db, { audience, page: 2 })` | `listProducts(db, { audience, cursor: nextCursor })`. `limit` is new: 20 unless you say otherwise, and 100 at most |
  | `{ items, total, page, pageSize }` from `listProducts`, also in `useProductList` and `reviveProductPage` | `{ items, nextCursor }`, and `total` when you pass `total: true`. That is a second query, so ask for it once and not on each page |
  | `nextCursor` and `cursor` are `{ createdAt: Date, id }` in `listInvoiceDocuments`, `listInvoiceIssuers`, `listMarketplaceDocuments`, `listMarketplaceInvoiceIssuers`, `listProgramConversions`, `listProgramConversionsForReconciliation`, `listProgramLinks`, `listBuyerPurchases`, `listPurchasesForReconciliation`, `listSellerApplications`, `listSellerEarnings`, `listSellerPayouts`, `listSellerPayoutsForReview` and `listUnresolvedOrderRefunds` | a text |
  | `earnings.cursor` and `payouts.cursor` for `refresh` of `useSellerSettlement`, and `linksCursor` and `conversionsCursor` of the partner programs in React | a text |
  | an error for a broken cursor names `cursor.id` or `cursor.createdAt` | `cursor` |
  | types `InvoiceDocumentCursor`, `InvoiceIssuerCursor`, `OrderRefundCursor`, `ProgramConversionCursor`, `ProgramLinkCursor`, `PurchaseCursor`, `SellerCursor` | `string` |
  
  - **Did you save a cursor, for example for a timer that goes on where it stopped?** Start that list at its first page after the update.
  - `listOrders`, `listPublicMarketplaceProducts` and the lists of reviews take null as `cursor`, too. Their cursors from before still work.
  - `listOrders` and `listProgramLinks` don't leave out a row any more that was made in the same millisecond as the last one of a page.
  - **Run `pushSchema` of `@openprim/commerce-orders` or your migrations:** `order` has two new indexes, `ix_order_buyer` and `ix_order_created`, so that `listOrders` finds each page without reading all orders. With many orders they take a while, and nobody can save an order meanwhile.
  - A cursor with a day that doesn't exist, or with the year 0, is wrong input like any other broken one.
- 74cb03a: Morning documents are for currencies with two decimals, such as ILS, EUR and USD.
  
  | Before | After |
  | --- | --- |
  | `issueInvoice(db, new MorningProvider(), credentials, { currency: 'JPY', … })`, and the same with ISK, KWD and every other currency without two decimals | `{ ok: false, error: { code: 'UNSUPPORTED', issued: 'no' } }`, and nothing is issued |
  
  **Did you send documents in such a currency? Compare them with their orders:** the amount was sent in hundredths.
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

## 0.2.0

### Minor Changes

- 607f7fa: Morning documents no longer have your idempotency key as their description. It's only in the remarks now, as before.
  
  `createMorningDocumentReader` still finds a document whose answer was lost. For new documents it looks through the ones of the same type from the days around the request, and for earlier ones it searches the description. **If you issue more than 200 documents of one type in three days, set `pageSize: 100` and `maxPages: 20`.** Otherwise such a document stays `unknown`, and nothing is issued again.
  
  Requests to Morning don't follow redirects. One is an error, like any other answer that isn't a success.
  
  If you call `reader.read` yourself, pass `requestedAt`, the time you asked for the document. `reconcilePreparedInvoiceDocument` does it for you, and passes it to your own readers too.

### Patch Changes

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
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0

## 0.1.7

### Patch Changes

- 62793f9: `drizzle-orm` is now marked as a required peer, because the main entry cannot load without it. You do not have to do anything: `@openprim/db`, which this package installs, already required it.

## 0.1.6

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.5

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.1.4

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Update the README.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.1.2

### Patch Changes

- 8567d13: Add `@openprim/util/outbound-fetch`: one outbound request with `redirect: 'manual'` (Cloudflare Workers refuse `redirect: 'error'` with a TypeError before any request), any 3xx or opaque redirect turned into `OutboundFetchError('redirect')` without following it, an optional request deadline (ended when the response arrives) and caller signal, bounded body reads with their own deadline (`remainingMs` gives what is left of a budget), deadlines that hold against a transport ignoring its signal and are refused above 2^31 - 1 ms (`OUTBOUND_MAX_TIMEOUT_MS`), typed `network` / `deadline` / `canceled` failures, an injectable fetch, and bounded body reads (16 MiB by default). The Google adapter (models.list and generateContent), the Resend adapter, the PayPal payout, subscription and refund requests and the Morning document reader now send through it, so they work inside Workers; before, every one of their requests failed there. The Google adapter also maps an HTTP 400 naming an invalid key (reason `API_KEY_INVALID` or "API key not valid") to `AuthError`, and a redirect to `FatalError`. A redirect answer to Resend is a non-retryable `MailProviderError`.
- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.5.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.5.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.5.1

#### Patch Changes

- fb4bbe0: Reject in-range minor amounts that the existing Morning JSON-number boundary cannot preserve exactly, before any credential or document request. Keep representable amounts and original native source behavior unchanged.

### 0.5.0

#### Minor Changes

- 838070b: Add bounded original-only Morning document observation for native reconciliation and searchable original-key metadata, without another issuance or copied money protocol.

#### Patch Changes

- `db` (0.6.1)

### 0.4.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.4.0

#### Minor Changes

- 0341477: Bind documents to original issuer/source content, cap linked credit notes and support read-only uncertain-result recovery.
- 23cbc81: Add verified encrypted issuer credential connections with original owner-scoped replay and redacted views.

### 0.3.0

#### Minor Changes

- 46cf90b: Add core payment evidence types and validation for receipts and invoice-receipts, including exact bigint total checks and typed `PAYMENT_EVIDENCE_REQUIRED` and `PAYMENT_TOTAL_MISMATCH` errors. Morning receipt issuance now emits payment rows instead of returning the pre-1.0.0 `UNSUPPORTED` refusal.
  
  Morning / GreenInvoice API `payment[].type` enum: cash = 1, cheque = 2, credit_card = 3, bank_transfer (electronic fund transfer) = 4, PayPal = 5, payment app (Bit etc.) = 10, other = 11; also documented: unpaid = -1, deduction at source = 0. Source: the GreenInvoice/Morning API enum as mirrored in the open-source client `yanivps/green-invoice` (`green_invoice/models.py`: PaymentType, DocumentType, PaymentCardType, PaymentDealType, IDocumentPayment fields date,type,price,currency,currencyRate,bankName,bankBranch,bankAccount,chequeNum,accountId,transactionId,cardType,cardNum,dealType,numPayments,firstPayment), read 2026-09-04; the official reference is https://developers.morning.co/api (Documents → Add document → payment) — it returned 404 from our network on 2026-09-04, so the mirror is the cited source.
  
  Document type codes there match the repo's existing 305/320/330/400 table (receipt = 400, tax invoice receipt = 320, receipt for donation = 405).

### 0.2.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.2.2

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
- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.2.0

#### Minor Changes

- 15b26e8: M6 claim-release discipline: release only on definitively-not-issued failures (InvoiceError.issued discriminator), provider_called_at phase stamp gates stale-claim reclaim, ambiguous stale claims surface typed RECONCILE_REQUIRED instead of re-issuing. invoice_document consumers must add the provider_called_at timestamptz NULL and claim_token text NULL columns.
- 999a616: BREAKING (mislabeled patch in 0.1.1): Morning provider now targets the real GreenInvoice v1 API — MorningCredentials drops companyId, createDocument drops the credentials parameter, default endpoints changed. This corrective minor adds: idempotency key stamped into document remarks (M3), legal serial mapped from response number, safe-range guard on bigint-to-decimal money conversion, fail-closed typed error for payment-bearing doc types (receipt/invoice_receipt), DocumentSpec.lang. Consumers of 0.1.x must drop companyId and upgrade to >=0.2.0.

### 0.1.1

#### Patch Changes

- d2772f5: Use GreenInvoice v1 JWT authentication and document contracts for Morning invoicing.

### 0.1.0

#### Minor Changes

- 97cb2f9: Add the new invoicing core package with idempotent invoice issuance and a mock provider.

#### Patch Changes

- f07bf8b: Add the Morning invoicing adapter subpath with token exchange, document creation, and typed error handling.
