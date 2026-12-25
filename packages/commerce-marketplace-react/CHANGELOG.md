# @openprim/commerce-marketplace-react

## 0.4.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/commerce-catalog-react@0.2.3
  - @openprim/commerce-marketplace@0.3.4
  - @openprim/commerce-orders-react@0.3.3
  - @openprim/util@0.8.2

## 0.4.1

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/commerce-catalog-react@0.2.2
  - @openprim/commerce-marketplace@0.3.3
  - @openprim/commerce-orders-react@0.3.2

## 0.4.0

### Minor Changes

- 21ca1b2: `@openprim/commerce-marketplace-react` no longer depends on `@openprim/commerce-catalog` and `@openprim/commerce-orders` itself, because it only took types from them. The types have the same shape, and `CreateVendorProductWire` is still exported. Both packages still come along through `commerce-marketplace`, `commerce-catalog-react` and `commerce-orders-react`.
  
  If your app imports one of them, install it yourself, for example `npm install @openprim/commerce-orders`.

## 0.3.0

### Minor Changes

- 6e65578: These packages no longer depend on other OpenPrim packages that they only took a type from, or didn't use at all:
  
  | Package | No longer depends on |
  |---|---|
  | `affiliate-react` | `affiliate`, `commerce-marketplace`, `ledger`, and with them the catalog, orders and stock packages |
  | `commerce-checkout` | `commerce-cart` |
  | `commerce-checkout-react` | `commerce-orders-react` |
  | `commerce-marketplace-react` | `ledger` |
  | `commerce-orders` | `tax` |
  | `content` | `search` |
  | `inventory` | `ledger` |
  | `notifications` | `mail` |
  
  `commerce-marketplace-react` still brings `ledger` along, through `commerce-marketplace`. The others no longer install what is in their row.
  
  If your app imports one of them, install it yourself, for example `npm install @openprim/mail`. They work together as before. The types have the same shape, and you can import them from the package that uses them: `AccountBalance` and the others from `affiliate-react`, `VendorBalance` from `commerce-marketplace-react/settlement`, `OrderTaxRate` from `commerce-orders/finance`, `ContentSearch` from `content`, and `EmailMessage` from `notifications/email`.

### Patch Changes

- Updated dependencies [6e65578]
- Updated dependencies [a6134be]
  - @openprim/commerce-orders@0.6.0
  - @openprim/util@0.7.0
  - @openprim/commerce-marketplace@0.3.2
  - @openprim/commerce-orders-react@0.3.1
  - @openprim/commerce-catalog-react@0.2.1

## 0.2.0

### Minor Changes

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
- 6451e34: Purchases from several sellers, and the partner programs that belong to them, move to the marketplace packages. `@openprim/commerce-checkout` is for a shop with one seller, and needs four packages less.
  
  | Before | After |
  |---|---|
  | `@openprim/commerce-checkout/purchase` | `@openprim/commerce-marketplace/purchase` |
  | `@openprim/commerce-checkout/paypal/purchase` | `@openprim/commerce-marketplace/paypal` |
  | `@openprim/commerce-checkout-react/purchase` | `@openprim/commerce-marketplace-react/purchase` |
  | `@openprim/commerce-inventory/commitments` | `@openprim/commerce-marketplace/commitments` |
  | `@openprim/commerce-fulfillment/manual` | `@openprim/commerce-marketplace/manual` |
  | `@openprim/affiliate/programs` | `@openprim/commerce-marketplace/programs` |
  | `@openprim/affiliate/conversions` | `@openprim/commerce-marketplace/conversions` |
  | `@openprim/affiliate/welcome` | `@openprim/commerce-marketplace/welcome` |
  
  - **The calls, the tables and what is saved stay the same.**
  - **`@openprim/affiliate` stays the package for partners of a shop:** commissions, balances, fraud checks and payouts. `@openprim/affiliate-react` shows the programs, so it takes its types from the marketplace package now.
  - **Do you run the fraud checks yourself for a program?** `ProgramEarnCtx` needs `evidence()` and `countBuyersWithIp(ipHash, windowHours)`. `@openprim/commerce-marketplace` passes both.
  - **New:** `@openprim/affiliate` exports `evaluateReferralSignup`, and `@openprim/commerce-inventory/holds` has the steps that `consume` and `release` are made of, for packages that need rules of their own. `@openprim/commerce-fulfillment` exports `fulfillmentLineStepId`.
  - **Is your shop the only seller?** Then `startCheckout`, `paypalCheckout` or `stripeCheckout` from `@openprim/commerce-checkout` do the job without vendors, partners and their settings.
- b3a30c8: An order shows buyers and sellers what they need. `getOrderById` and `listOrders` give everything only with `orders.manage`, or for `system`.
  
  | Before | After |
  |---|---|
  | `getOrderById(db, { ...user, vendorId }, orderId)` and `listOrders(db, { ...user, vendorId })` return a `StoredOrder` for what this seller sold | a `VendorOrder`, from `@openprim/commerce-orders`, which has no `buyerRef`. What they bought themselves is still a `StoredOrder`: `if ('buyerRef' in order)` tells them apart |
  | `getVendorOrders(db, user)` of `@openprim/commerce-marketplace` returns `Page<Order>` | `Page<VendorOrder>` |
  | `order.fulfillmentState.steps[stepId]` has the whole result that you saved with `recordStep` | the same with `orders.manage`. Buyers and sellers get `kind`, `lineId`, `status`, `carrierName`, `trackingNumber`, `trackingUrl` and `sentAt`, as far as they are text |
  | `buyerRef` of an `OrderView` in `@openprim/commerce-orders-react` | can be missing, for a seller |
  | `useVendorOrders()` of `@openprim/commerce-marketplace-react` has a `Page<Order>` | `Page<VendorOrderView>`, without `buyerRef` |
  
  - **Does a seller send parcels?** The name and the address are in `shipment.address`, as before, and `markSent` returns them.
  - **Does your server read orders in the name of a buyer or seller, and need more?** Read with `system` from `@openprim/util/actor`, and send on only what they may see.
  - What is saved stays the same.
  - **In the browser, update `@openprim/commerce-orders-react` and `@openprim/commerce-marketplace-react` together with your server,** because earlier versions expect a `buyerRef` in every order.
- ad80ac7: The calls for purchases, sellers and partners throw when they fail, and `error` has the reason, too. So a button that waits for the call knows that it has not worked. You don't have to catch the error when your screen uses `error`. When it does not, your `Button` shows it, or the browser reports it. An answer for somebody who has signed out in the meantime ends as an `AbortError`, which `Button` and `Form` of `@openprim/ui-primitives` leave out.
  
  This is for `usePurchase` and `useVendorSettlement` of `@openprim/commerce-marketplace-react`, and `usePrograms` of `@openprim/affiliate-react`.
  
  | Before | After |
  |---|---|
  | `const purchase = await commit()`, and `null` when it failed | `await commit()` throws. The same for `prepare`, `cancel`, `apply`, `saveShipping`, `requestPayout`, `cancelPayout`, `mature`, `enroll`, `createLink` and `setLinkActive` |
  | `refresh()` | `reload()` |
  | `busy` | `pending` |
  | `needsRefresh` | `needsReload` |
  | `<PurchaseProvider initialResponse={response}>` | `<PurchaseProvider initialData={response}>` |
  | `error.message` is the same as `error.code` | it is a text for the person. `error.code` stays as it is |
  | a second call of `usePrograms` while one is running gives `null` | it throws, with the code `PROGRAM_BINDING_BUSY` |
- ad80ac7: The hooks of a shop take the client as their first argument, so nothing has to stand around a screen. Lists come page by page: `items`, `hasMore` and `loadMore()`. All of them take `initialData`, and what they give back fits into `QueryBoundary` and `DataTable` of `@openprim/ui-primitives`.
  
  **All four packages**
  
  | Before | After |
  |---|---|
  | `<CatalogProvider client={client}>`, `<OrdersProvider client={client}>`, `<ReviewsProvider client={client}>`, `<MarketplaceProvider client={client}>` | gone. Pass the client to the hook |
  | a client that is made in the component is fine | make it once, outside the component |
  | `CatalogProviderError`, `OrdersProviderError`, `ReviewsProviderError`, `MarketplaceProviderError`, and `isCatalogProviderError`, `isOrdersProviderError`, `isReviewsProviderError`, `isMarketplaceProviderError` | gone |
  | the types `MarketplaceContextValue` and `AsyncResource`, and `useReviewsClient` | gone. `Loaded` and `List` of `@openprim/util/react` are the types of what the hooks give back |
  | the old record stays while the hook loads another one, also beside an error | it goes at once. Pass `keepData: true` beside `initialData` to keep it while the new one loads |
  
  **Products**
  
  | Before | After |
  |---|---|
  | `const { product } = useProductBySlug(slug)` | `const { data: product } = useProductBySlug(client, slug)`. `undefined` until it has loaded, and `null` when there is none |
  | `const { product } = useProductById(id)` | `const { data: product } = useProductById(client, id)` |
  | `useProductBySlug(slug, { audience: 'admin' }, { initialData })` | `useProductBySlug(client, slug, { audience: 'admin', initialData })`, and the same for `useProductById` |
  | `const { page } = useProductList(filter)` and `page?.items` | `const { items, hasMore, loadMore } = useProductList(client, filter)` |
  | `useProductList(filter, { initialData: page })` | `useProductList(client, filter, { initialData: page })`, where `page` is `{ items, nextCursor }` |
  | `page.total` | `total`, when the filter has `total: true` |
  
  **Orders**
  
  | Before | After |
  |---|---|
  | `const { order } = useOrder(id, { initialData })` | `const { data: order } = useOrder(client, id, { initialData })`. `undefined` until it has loaded, and `null` when there is none |
  | `const { page } = useOrderList(filter, { initialData })` and `page?.items` | `const { items, hasMore, loadMore } = useOrderList(client, filter, { initialData })` |
  
  **Reviews**
  
  | Before | After |
  |---|---|
  | `const { data } = useReviewList(productId, { limit, cursor }, page)` and `data?.items` | `const { items, hasMore, loadMore } = useReviewList(client, productId, { limit, initialData: page })` |
  | `useRatingAggregate(productId, stars)` | `useRatingAggregate(client, productId, { initialData: stars })` |
  | `const { submit, pending, error, result, optimistic, reset } = useSubmitReview()` | `const { submit, pending, error } = useSubmitReview(client)` |
  | `result` | what `submit` gives back |
  | `optimistic`, and the type `OptimisticReview` | gone. To show the review at once, use `setItems` of `useReviewList` |
  | `reset()` | gone. `error` goes away with the next try |
  | `error` is `undefined` without an error | `null` |
  
  **Marketplace**
  
  | Before | After |
  |---|---|
  | `const { vendor } = useVendorProfile({ initialData })` | `const { data: vendor } = useVendorProfile(client, { initialData })` |
  | `const { page } = useVendorOrders(filter, { initialData })` and `page?.items` | `const { items, hasMore, loadMore } = useVendorOrders(client, filter, { initialData })` |
  | `useApplyAsVendor()`, `useCreateVendorProduct()`, `useUpdateVendorProduct()` | the same with the `client` |
  | their `result` | what `apply`, `create` and `update` give back |
  | their `optimistic` and `reset()`, and the type `OptimisticVendor` | gone |
  | their `error` is `undefined` without an error | `null` |
  
  An error shows up once: in `error` when your screen uses it, and nobody has to catch it then. Otherwise the call throws it to your `Button` or `Form`, and to the browser when nobody waits.
  
  **Make the client once,** outside your components or with `useMemo`. Another client starts again and shows nothing of the one before, so a hook that loads ends in an error that says so when the client is new in every render. If somebody else can sign in without a new page, give the screen the user as its `key`.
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
- Updated dependencies [6728ee3]
- Updated dependencies [106fd14]
- Updated dependencies [30b9117]
- Updated dependencies [4d1fbec]
- Updated dependencies [b37a060]
- Updated dependencies [9c83f9d]
- Updated dependencies [30b9117]
- Updated dependencies [de0c75b]
- Updated dependencies [89294c9]
- Updated dependencies [0ba6d58]
- Updated dependencies [9bed67d]
- Updated dependencies [cb58200]
- Updated dependencies [c19650e]
- Updated dependencies [6451e34]
- Updated dependencies [c1b2ec1]
- Updated dependencies [d46a863]
- Updated dependencies [0ba6d58]
- Updated dependencies [b3a30c8]
- Updated dependencies [6ec604a]
- Updated dependencies [8d5772a]
- Updated dependencies [05b6517]
- Updated dependencies [ad80ac7]
- Updated dependencies [468f53e]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/commerce-orders@0.5.0
  - @openprim/commerce-marketplace@0.3.0
  - @openprim/commerce-catalog@0.2.0
  - @openprim/commerce-orders-react@0.3.0
  - @openprim/commerce-catalog-react@0.2.0
  - @openprim/ledger@0.3.0

## 0.1.6

### Patch Changes

- Updated dependencies [79e8fef]
- Updated dependencies [02d5be3]
- Updated dependencies [942021e]
- Updated dependencies [64b5a99]
- Updated dependencies [37b7830]
- Updated dependencies [b30196f]
- Updated dependencies [e06f56a]
- Updated dependencies [942021e]
- Updated dependencies [67bf27f]
  - @openprim/commerce-catalog@0.1.6
  - @openprim/commerce-marketplace@0.2.0
  - @openprim/ledger@0.2.0
  - @openprim/commerce-orders@0.4.0
  - @openprim/commerce-orders-react@0.2.1

## 0.1.5

### Patch Changes

- Updated dependencies [a405a2e]
  - @openprim/commerce-orders@0.3.0
  - @openprim/commerce-orders-react@0.2.0
  - @openprim/commerce-marketplace@0.1.7

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [858f6e4]
- Updated dependencies [1ef2100]
  - @openprim/commerce-catalog@0.1.5
  - @openprim/commerce-catalog-react@0.1.3
  - @openprim/commerce-marketplace@0.1.6
  - @openprim/commerce-orders@0.2.2
  - @openprim/commerce-orders-react@0.1.4
  - @openprim/ledger@0.1.7

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/commerce-catalog-react@0.1.2
  - @openprim/commerce-catalog@0.1.4
  - @openprim/commerce-marketplace@0.1.5
  - @openprim/commerce-orders-react@0.1.3
  - @openprim/commerce-orders@0.2.1
  - @openprim/ledger@0.1.6

## 0.1.2

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @openprim/commerce-marketplace@0.1.4
  - @openprim/commerce-orders@0.2.0
  - @openprim/commerce-orders-react@0.1.2

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/commerce-catalog-react@0.1.1
  - @openprim/commerce-catalog@0.1.3
  - @openprim/commerce-marketplace@0.1.3
  - @openprim/commerce-orders-react@0.1.1
  - @openprim/commerce-orders@0.1.3
  - @openprim/ledger@0.1.4

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.2

#### Patch Changes

- Updated dependencies [24d17e0]
  - `commerce-marketplace` (0.4.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [f014ef8]
- Updated dependencies [7caf0a0]
- Updated dependencies [cd36b8b]
  - `commerce-marketplace` (0.3.0)
  - `commerce-catalog` (0.3.0)
  - `commerce-catalog-react` (0.1.1)
  - `commerce-orders` (0.3.2)

### 0.2.0

#### Minor Changes

- e307434: Add owner-isolated seller workspace bindings for original native balances, shipping and reviewed payout requests.

#### Patch Changes

- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [cee623c]
- Updated dependencies [7617971]
- Updated dependencies [1b6a9c5]
- Updated dependencies [684b8b9]
- Updated dependencies [a917cb1]
  - `commerce-orders` (0.3.0)
  - `commerce-orders-react` (0.1.0)
  - `commerce-marketplace` (0.2.0)

### 0.1.4

#### Patch Changes

- d5e833c: Add a seller-owned atomic listing capability composing catalog variants and existing inventory. Validate ownership on each resource, preserve SKU identity, reject stock edits below buyer commitments and contain failures within authentic database transactions. Update dependent wire fixtures for explicit variant status.
- Updated dependencies [889bb72]
- Updated dependencies [d5e833c]
- Updated dependencies [d5e833c]
  - `commerce-orders` (0.2.0)
  - `commerce-catalog` (0.2.0)
  - `commerce-catalog-react` (0.1.0)
  - `commerce-marketplace` (0.1.0)
  - `commerce-orders-react` (0.0.2)

### 0.1.3

#### Patch Changes

- `commerce-catalog` (0.1.3)
  - `commerce-marketplace` (0.0.4)
  - `commerce-orders` (0.1.5)

### 0.1.2

#### Patch Changes

- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
  - `commerce-marketplace` (0.0.3)
  - `commerce-orders` (0.1.4)
  - `commerce-catalog` (0.1.2)

### 0.1.1

#### Patch Changes

- `commerce-catalog` (0.1.1)
- `commerce-marketplace` (0.0.2)
- `commerce-orders` (0.1.3)

### 0.1.0

#### Minor Changes

- eb95d25: Initial release of `commerce-marketplace-react`: headless React vendor-dashboard adapter over the `commerce-marketplace` core. Exports `MarketplaceProvider`, `useVendorProfile`, `useVendorOrders`, `useApplyAsVendor` (call-time optimistic + last-write-wins + reset-orphan), `useCreateVendorProduct`, `useUpdateVendorProduct`, revive helpers, and typed error guards. IDOR-clean client seam — `vendorId` derivation is host-endpoint responsibility, never a client param.
