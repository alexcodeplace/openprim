# @openprim/commerce-catalog-react

## 0.2.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/commerce-catalog@0.2.2
  - @openprim/util@0.8.2

## 0.2.2

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0

## 0.2.1

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0

## 0.2.0

### Minor Changes

- 4d1fbec: The hooks turn the JSON of your server into dates and bigint amounts, as those for carts and reviews do. Your client returns what `response.json()` gives.
  
  | Before | After |
  | --- | --- |
  | `listOrders: async (filter) => reviveOrderPage(await response.json())` in your `OrdersClient` | `listOrders: async (filter) => response.json()` |
  | `getOrderById: async (id) => reviveOrder(await response.json())`, or null | `getOrderById: async (id) => response.json()`, or null |
  | `getProductBySlug` and `getProductById` with `reviveProduct(await response.json())` in your `CatalogClient` | `response.json()`, or null |
  | `listProducts: async (filter) => reviveProductPage(await response.json())` | `listProducts: async (filter) => response.json()` |
  | the methods of `OrdersClient` and `CatalogClient` return `Promise<OrderView \| null>`, `Promise<Page<Product>>` and so on | `Promise<unknown>`. If you call your client without the hooks, use `reviveOrder`, `reviveOrderPage`, `reviveProduct` or `reviveProductPage` there |
  
  A client that still calls these functions keeps working. An answer that is no order or product is in `error` as an `OrderWireError` or `ProductWireError`, and no longer breaks your page while it is drawn.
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

### Patch Changes

- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [30b9117]
- Updated dependencies [89294c9]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/commerce-catalog@0.2.0

## 0.1.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/commerce-catalog@0.1.5

## 0.1.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/commerce-catalog@0.1.4

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
  - @openprim/commerce-catalog@0.1.3

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.1

#### Patch Changes

- Updated dependencies [7caf0a0]
  - `commerce-catalog` (0.3.0)

### 0.1.0

#### Minor Changes

- d5e833c: Add a transaction-checked variant lifecycle with stable SKU identities, exact prices and archival. Public reads and new checkout attempts exclude archived variants while committed payment recovery remains stable. Price replacement now requires an active database transaction; variant wire data carries an explicit status.

#### Patch Changes

- Updated dependencies [d5e833c]
  - `commerce-catalog` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [0b1a962]
  - `commerce-catalog` (0.1.0)
