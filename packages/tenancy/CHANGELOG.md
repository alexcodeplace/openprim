# @openprim/tenancy

## 0.5.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.

## 0.5.2

### Patch Changes

- 7b54889: - A request without a role gets `UnknownRoleError` (422), the same as one with a role that you don't have. This is for `setRole`, `add` and `handOver` of `createMembers`, and for `invite`. It was an error without a status.
  - A request without the ID of a member or an invitation gets `NotAMemberError` or `InvitationNotFoundError` (404), the same as one with a wrong ID.
  - With `handOver`, the owner leaves only for `{ leave: true }`, and not for `{ leave: false }`.

## 0.5.1

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.

## 0.5.0

### Minor Changes

- cc5227d: **Invitations by email**, in `@openprim/tenancy/invitations`:
  
  ```ts
  const invitations = createInvitations({ db, roles, manage: 'members:manage', rateLimit, send })
  await invitations.invite(actor, { email: 'dan@example.com', roleKey: 'viewer' })
  await invitations.accept(secret, { userId, email }) // the user who is signed in
  ```
  
  - The link works once and ends after 7 days. It is for the address that was invited, unless you say otherwise, and it signs nobody in.
  - You can list the open ones, take one back and send it again. Your `send` is called once for each, and again when it failed or took longer than a minute.
  - It works as long as the one who invited is an active member who may give the role. Otherwise somebody else can send it again.
  - The limit counts for each person, whatever team they invite to. `alsoSave` saves an entry in your log together with the change.
  - It has a table of its own. An app without invitations needs no migration.
  
  **The page of a team**, in `@openprim/tenancy/members`: `createMembers` lists the members with the names that your app looks up, gives the teams of a user, and changes, removes and freezes members. Nobody gives a role that can do more than they can themselves. `handOver` makes another member the owner, and the one before gets another role or leaves, in one step. `alsoSave` saves an entry in your log together with every change.
  
  **Only as many members as the plan allows:** `beforeJoin`, for `createInvitations` and `createMembers`, runs in the transaction that makes somebody an active member, and refuses with your own error. Two people can't take the last seat.
  
  **`dbTenants(tx)`** takes a transaction of your app, so that a change of members is saved together with yours. At the levels `repeatable read` and `serializable` it throws for the changes that the last owner can't make, because two owners could leave at once there.
  
  **If you wrote a `TenancyStore` of your own**, it works as before. `removeMember`, `setMemberRole`, `freezeMember` and `activateMember` can take one more argument, `was`, which `createMembers` gives them: change the member only while they are still that.

## 0.4.1

### Patch Changes

- 69bc953: The README of each of these packages begins with an install line that has everything its first example needs, and the examples of `ai`, `cache` and `realtime` are new.

## 0.4.0

### Minor Changes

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
- 32957c8: Teams and their members can live in Cloudflare D1, too:
  
  ```ts
  import { d1 } from '@openprim/db/d1'
  import { dbTenants, pushSchema, tenantSchema } from '@openprim/tenancy/store-db'
  
  const db = d1(env.DB, tenantSchema)
  await pushSchema(db)
  const teams = createTenancy({ store: dbTenants(db), roles })
  ```
  
  Everything works as on Postgres, also when two owners leave at the same moment. For a migration file, `tenantsD1Sql()` gives the statements.
- 9e93502: `teams.actor(teamId, userId)` gives `{ userId, tenantId, capabilities }`, which every package takes as the one who does something. It has no capabilities for strangers, frozen members and teams that are not active. Roles have one place: `roles`, as a map or an adapter. Your tables stay as they are.
  
  | Before | After |
  | --- | --- |
  | `teams.resolveCapabilities(userId, teamId)` | `(await teams.actor(teamId, userId)).capabilities`. **The team comes first** |
  | `createTenancy({ store, rbac: createTriadRbac(db) })` | `createTenancy({ store, roles: dbRoles(db) })` |
  | `createTenancy({ store, rbac: createFlatRbac({ roleMap }) })` | `createTenancy({ store, roles: roleMap })` |
  | `createFlatRbac()` without a map | write its map yourself: `owner` and `admin` had `manage_settings`, `manage_users`, `moderate_posts`, `read`; `moderator` had `moderate_posts`, `ban_users`, `read`, `create_post`; `member` had `read`, `create_post`, `create_thread`; `guest` had `read` |
  | `createFlatRbac`, `DEFAULT_FLAT_ROLE_CAPABILITIES`, `FLAT_ROLE_NAMES`, `FlatRbacConfig`, `FlatRoleName` from `@openprim/tenancy/rbac-flat` | removed, with the import path |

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
- aa14572: `addMember` throws `TenantNotFoundError` for a team that is deleted at the same moment, too.
- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.

## 0.3.0

### Minor Changes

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
- 4ff4b5f: An invited member can be let in now, and a frozen one back in:
  
  ```ts
  await teams.approveMember(teamId, userId)
  await teams.unfreezeMember(teamId, userId)
  ```
  
  - `approveMember` never brings back somebody who is frozen: it throws `MembershipFrozenError`.
  - `unfreezeMember` gives back the status from before. Whoever was only invited still has to be approved.
  - Both work with `dbTenants` and `createMemoryTenancyStore`. If you wrote a `TenancyStore` of your own, add `activateMember` to it, and let `freezeMember` save the status from before. Without `activateMember`, both calls throw, and everything else works as before.
  - `createMemoryTenancyStore` keeps the last active owner now, as `dbTenants` does: removing or freezing them, or giving them another role, throws `LastOwnerError`.
  - These calls don't check who makes them. The README shows a check for all of them.
- df93f45: `teams.can(teamId, userId, 'projects:read')` answers whether somebody may do one thing in a team. The team comes first, as in the calls that change members. `resolveCapabilities` still gives you the whole list.
- 83ec6b3: Teams and their members can live in your Postgres now, without a store of your own:
  
  ```ts
  import { createTenancy } from '@openprim/tenancy'
  import { dbTenants } from '@openprim/tenancy/store-db'
  
  const teams = createTenancy({ store: dbTenants(db), roles: { owner: ['projects:write'], viewer: ['projects:read'] } })
  ```
  
  - The path has the tables too: call `pushSchema(db)`, or export `tenants` and `members` from your schema file for Drizzle Kit. They are called `tenancy_tenants` and `tenancy_members`.
  - Whoever creates a team is its first member. A slug that is taken throws `SlugTakenError`, and adding somebody twice throws `AlreadyMemberError`. The last active owner can't be removed, frozen or given another role: that throws `LastOwnerError`.
  - `createTenancy` takes your roles as a plain object in `roles`. `rbac` works as before.
  - A role with a name that every object has, such as `constructor`, gives no permissions. `createFlatRbac` threw a `TypeError` for it.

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

## 0.2.0

### Minor Changes

- 62793f9: Installing `@openprim/tenancy` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/rbac-triad`, `/isolation-fk` or `/isolation-rls`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.

## 0.1.7

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.6

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c826ae4: Rewrite the description with the words people search npm for.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.1.5

### Patch Changes

- Security fix for `createFkIsolation`. Upgrade if you use it with a Drizzle cache.

  - Where you clear a scoped query, replace `db.$cache.invalidate({ tags: 'items' })` with `db.$cache.invalidate({ tags: tenantCacheTag(tenantId, 'items') })`, once per tenant, with the tenant ID you pass to `scopeQuerier`. Import `tenantCacheTag` from `@openprim/tenancy/isolation-fk`.
  - Use `tenantCacheTag` for queries you build around a scoped one, too.
  - When every instance runs 0.1.5, clear your old plain tags once.
  - Scoped queries offer the methods that keep the tenant filter. Others throw `ScopeViolationError`.

## 0.1.4

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.1.3

### Patch Changes

- Security fix for `createFkIsolation`. Upgrade if you use it. It now applies the tenant filter in cases where it did not. `runInTenant` was not affected.

  What behaves differently:

  - Set operations (`union`, `unionAll`, `intersect`, `intersectAll`, `except`, `exceptAll`), lateral joins and `update … from` throw `ScopeViolationError`, even between two scoped queries.
  - An upsert whose `set` contains the tenant key throws `ScopeViolationError`.
  - An upsert that conflicts with another tenant's row succeeds but writes nothing.

  Use `createFkIsolation` for queries built with Drizzle's query builder. Use `runInTenant`, with a row-level security policy on each tenant table, for SQL you write yourself.

## 0.1.2

### Patch Changes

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

### 0.0.8

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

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
