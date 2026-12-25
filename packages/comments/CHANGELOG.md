# @openprim/comments

## 0.5.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/db@0.5.5
  - @openprim/util@0.8.2

## 0.5.1

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/db@0.5.3

## 0.5.0

### Minor Changes

- 6e65578: `@openprim/comments` no longer installs `@openprim/ai`. If you use `decisionModerator` with an adapter of `@openprim/ai`, install that package yourself: `npm install @openprim/ai`. The adapters fit as before, and an object of your own with the same `evaluate` fits, too.

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/db@0.5.2

## 0.4.0

### Minor Changes

- 8695031: A change that takes more than one statement is saved as a whole: in a transaction on Postgres, in one batch on D1. A Postgres client that has no transactions is refused with a clear error, before anything is written.
  
  | Before | After |
  |---|---|
  | `drizzle(neon(url), { schema })` from `drizzle-orm/neon-http`, for changes in `@openprim/comments` and `@openprim/menus` | `neon(url, schema)` from `@openprim/db/neon` |
  | the same for changes in `@openprim/content` and `@openprim/fields`, for `deleteSubmission` with `onChange`, and for the default language in `@openprim/i18n-content` | the same |
  
  The versions and autosaves of an entry, and previews and backups of field definitions, need such a client for reading too. All other reading works without transactions.
  
  `importContent` with `mode: 'merge'` still saves entry by entry, so that a long import does not hold up others. When it stops halfway, run it again.
  
  Any other Drizzle client works as it is, or through `fromDrizzle(client)` from `@openprim/db`. Update these packages and `@openprim/db` together.
- 90a0725: Comments come with their route and a client for the browser:
  
  - `handleComments(request, { db, origin, actor, sanitize, mayRead, visitorLimit })` from `@openprim/comments/http` answers visitors and moderators. `mayRead` says who may see a record, and so who may list and post comments on it.
  - `httpComments('/api/comments')` from `@openprim/comments/browser` lists, posts, edits, reviews and removes them. It needs no React.
- d25a634: Comments have fewer calls, and all of them in the same order: the database, the person, then the rest. The author of a comment is who is signed in, so you say it once. Every call that writes gives back the comment and takes `onChange`, which returns queries of yours that are saved together with the change.
  
  | Before | After |
  |---|---|
  | `{ id: 'ann', canModerate: true }` | `{ userId: 'ann', capabilities: ['comments.moderate'] }`, which `auth.require` gives you |
  | `post(db, { target, body, author: { kind: 'user', userId } }, actor, sanitize, { scope })` | `post(db, actor, { target, body }, { sanitize, scope })` |
  | `post(db, { target, body, author: { kind: 'guest', name, email, url } }, null, sanitize)` | `post(db, null, { target, body, guest: { name, email, url } }, { sanitize })` |
  | a moderator posts with `author: { kind: 'user', userId: 'bob' }`, in the name of somebody else | `post(db, { userId: 'bob', capabilities: ['comments.moderate'] }, { target, body }, { sanitize })` |
  | somebody who is signed in posts with `author: { kind: 'guest', … }` | `post(db, null, { target, body, guest }, { sanitize })` |
  | `initialStatus: 'published'` | `status: 'published'` |
  | `postModerated(db, input, actor, sanitize, moderator)` from `@openprim/comments/moderation` | `post(db, actor, input, { sanitize, moderator })` |
  | `moderate(db, id, moderator, actor)` from `@openprim/comments/moderation` | `moderate(db, actor, id, moderator)` from `@openprim/comments` |
  | `edit(db, id, body, actor, sanitize)` | `edit(db, actor, id, body, { sanitize })` |
  | `setStatus(db, id, status, actor)`, `remove(db, id, actor)`, `removeTarget(db, target, actor)` | `setStatus(db, actor, id, status)`, `remove(db, actor, id)`, `removeTarget(db, actor, target)` |
  | `list(db, target, query, actor)` | `list(db, actor, { target, ...query })`, with `null` for a visitor |
  | `listForModeration(db, query, actor)` | `list(db, actor, query)` without `target` |
  | `getById(db, id, actor)` | `getById(db, actor, id)` |
  | `countCommentsByTargets(db, targets, actor, { scope })` | `countCommentsByTargets(db, actor, targets, { scope })` |
  | `post`, `edit` and `setStatus` give `{ id, target }` (type `EntityRef`) | they give the comment |
  | `CommentAuthzError` (`COMMENT_AUTHZ`) | `PermissionDeniedError`, `isPermissionDeniedError` from `@openprim/util/actor` (`PERMISSION_DENIED`) |
  | `error.field` is `author.name`, `author.email` or `author.url` | `guest.name`, `guest.email`, `guest.url` |
  | types `CommentModerator`, `CommentModerationControl` from `@openprim/comments/moderation` | from `@openprim/comments` |
  | type `StoreOpts` | `CommentOptions` |
  
  The errors have a `publicError` with the status to answer with. The table and what is in it stay as they are.
- 5f82b27: These packages export only what an app calls. What the packages use inside is no longer among it.
  
  | Before | After |
  |---|---|
  | `assertCanManageMenus`, `MAX_ITEMS_PER_MENU`, `MAX_MENU_DEPTH`, `MENU_KEY_RE` from `@openprim/menus` | gone. Every call checks the right and the limits itself, and says so with an error |
  | `isMenuConflictError(error)` | `error.name === 'MenuConflictError'`, or `error.publicError.code === 'MENU_CHANGED'` |
  | `normalizeCommentInput`, `assertCanModify`, `assertCanModerate`, `encodeCursor`, `decodeCursor`, `clampLimit` and the types `Keyset`, `ClampLimitOptions` from `@openprim/comments` | gone. Pass the `nextCursor` of a list back as you got it |
  | `MAX_BODY_LEN` from `@openprim/comments` | gone. A comment can have 10,000 characters |
  | `CLASSIFY_TIMEOUT_MS` from `@openprim/comments/moderation` | gone. A moderator has 10 seconds |
  | `CommentNotFoundError`, `CommentSanitizationError`, `CommentModerationConflictError` and the other error classes, and `isCommentError`, from `@openprim/comments/moderation` and `@openprim/comments/moderation/decision` | from `@openprim/comments`, which has `CommentModerationError` now too |
  | `STATUS_VALUES`, `assertFieldKey`, `assertEntityType`, `assertEntityId` from `@openprim/i18n-content` | gone |
  | `pushSchema`, `i18nContentMigrationSql`, `i18nContentD1Sql` from `@openprim/i18n-content/migrate` | from `@openprim/i18n-content` |
  | `isI18nTranslatorError`, `isUnknownLocaleError`, `isSourceUnavailableError`, `isNoAdaptersConfiguredError` from `@openprim/i18n-translator` | look at `error.code`: `UNKNOWN_LOCALE`, `SOURCE_UNAVAILABLE`, `NO_ADAPTERS_CONFIGURED` |
  | `LOCALE_BCP47` from `@openprim/seo/hreflang`, `MAX_IMAGES_PER_URL` from `@openprim/seo/sitemap` | gone. `buildHrefLangs` and `renderUrlSet` use them inside |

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
- Updated dependencies [d0dd3ec]
- Updated dependencies [fa8c2af]
- Updated dependencies [8695031]
- Updated dependencies [d306041]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [85297d9]
- Updated dependencies [d46a863]
- Updated dependencies [ec20322]
- Updated dependencies [ed8b69f]
- Updated dependencies [6ec604a]
- Updated dependencies [064afb1]
- Updated dependencies [e09e69c]
- Updated dependencies [8d5772a]
- Updated dependencies [3d6782b]
- Updated dependencies [05b6517]
- Updated dependencies [7d1405f]
- Updated dependencies [468f53e]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/db@0.5.0
  - @openprim/ai@0.3.0

## 0.3.0

### Minor Changes

- 71f90fd: Comments work on D1: pass the D1 client. `pushSchema(db)` creates the table, on Postgres and on D1, and `commentsD1Sql()` gives the statements for a D1 migration file.
  
  `getById` returns published comments. Pass the signed-in actor to also get that person's own comments, and a moderator to get any comment, as `list` already works. An edit by anyone but a moderator puts a published comment back to `pending`, so approve it again or run `moderate` on it.
  
  The `scope` option limits every read and change to your own SQL condition over the comments table. Anything but SQL is refused. `edit` and `setStatus` throw `CommentNotFoundError` for a comment that is removed meanwhile, and `remove` works also when a reply arrives at the same moment.
  
  **What you have to do:** if your moderation screen reads a comment with `getById`, pass the moderator as the third argument. If you pass `scope`, make sure it is a Drizzle `sql` condition.
  
  `@openprim/db/sqlite/d1` has the type `PortableQuerier`, for functions that take a PostgreSQL client or a D1 client, and `@openprim/db/locking` has `isD1Client`.
- cab5e36: Delete what hangs on a record that you delete: `removeTarget(db, target, moderator)` deletes its comments, and `removeTranslations(db, { entityType, entityId })` its translations. On PostgreSQL, call them in the same transaction.
  
  `list` and `listForModeration` of comments also give the `total` when you ask `withTotal: true`.

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [4a081aa]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/ai@0.2.4

## 0.2.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ai@0.2.3

## 0.2.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/ai@0.2.2
  - @openprim/db@0.3.2

## 0.2.3

### Patch Changes

- A signed-in author has to be the actor who posts the comment. To import comments of other people, post them as an actor with `canModerate`. The link of an author has to use http or https; stored links that do not are left out when you read a comment.

## 0.2.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/ai@0.2.1

## 0.2.1

### Patch Changes

- Updated dependencies [3c593b9]
- Updated dependencies [cd02914]
- Updated dependencies [2ed560c]
- Updated dependencies [6b0b58f]
- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8567d13]
  - @openprim/ai@0.2.0
  - @openprim/db@0.3.0

## 0.2.0

### Minor Changes

- 95f057e: Add actor-scoped per-target batch counts and a grouped query for sorting authorized targets by comment count on D1 and Postgres.

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.5

#### Patch Changes

- Updated dependencies [9e25c85]
  - `ai` (0.6.0)

### 0.2.4

#### Patch Changes

- Updated dependencies [c841ac2]
  - `ai` (0.5.0)

### 0.2.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.2.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [095e0bd]
  - `ai` (0.4.0)

### 0.2.0

#### Minor Changes

- 6fabbe2: Harden shared evaluation policy and explicit Cloudflare REST transport. Add the privacy-safe comments decision bridge, bounded classifier control and atomic snapshot reclassification. Remove the pre-1.0 AiClassifyClient/aiModerator exports in favor of the shared evaluation adapter.

#### Patch Changes

- Updated dependencies [6fabbe2]
  - `ai` (0.3.0)

### 0.1.4

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.1.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.1.0

#### Minor Changes

- 3a08f33: Add `listForModeration(db, query, actor)` — a cross-target, status-filtered, keyset-paginated moderation queue. `actor.canModerate` is required unconditionally (fail-closed even for published rows); default `status=['pending']`, default `order='newest'`. The shipped `list`/`count` remain target-scoped. Adds a `(status, created_at_ms, seq)` index (`commentsTableSql` — additive `CREATE INDEX IF NOT EXISTS`).

### 0.0.2

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)
