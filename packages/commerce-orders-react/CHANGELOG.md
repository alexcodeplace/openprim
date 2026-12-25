# @openprim/commerce-orders-react

## 0.3.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/commerce-orders@0.6.3
  - @openprim/util@0.8.2

## 0.3.2

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/commerce-orders@0.6.1

## 0.3.1

### Patch Changes

- Updated dependencies [6e65578]
- Updated dependencies [a6134be]
  - @openprim/commerce-orders@0.6.0
  - @openprim/util@0.7.0

## 0.3.0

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
- cb58200: Who does something is what your sign-in returns, `{ userId, capabilities }`, and comes right after the database. A permission with a name takes the place of `isAdmin`. Your own webhooks and timers pass `system`.
  
  ```ts
  import { system, type Actor } from '@openprim/util/actor'
  ```
  
  | Before | After |
  |---|---|
  | `{ userId, isAdmin: true }` | `{ userId, capabilities: ['orders.manage'] }`, or `system` where nobody is signed in |
  | `{ userId }` | `{ userId, capabilities: [] }` |
  | `{ vendorId }`, `{ userId, vendorId }` | `{ userId, capabilities, vendorId }`. `userId` is always there |
  | `getOrderById(db, orderId, actor)` | `getOrderById(db, actor, orderId)` |
  | `executeRefund(db, orderId, lines, refund, actor, options)` | `executeRefund(db, actor, orderId, lines, refund, options)` |
  | `issueDownloadToken(db, grantId, requester, storage, options)` | `issueDownloadToken(db, requester, grantId, storage, options)` |
  | `getCheckoutStatus(deps, orderId, buyer)` | `getCheckoutStatus(deps, buyer, orderId)` |
  | `approveVendor(tx, vendorId, admin)`, `suspendVendor(tx, vendorId, admin)` | `approveVendor(tx, actor, vendorId)`, `suspendVendor(tx, actor, vendorId)` |
  | `setVendorCommissionRate(tx, vendorId, admin, bps)` | `setVendorCommissionRate(tx, actor, vendorId, bps)` |
  | `type Actor` from `@openprim/commerce-orders` (also `/contract`), `@openprim/commerce-orders-react` and `@openprim/commerce-fulfillment` | `type Actor` from `@openprim/util/actor`, and `type OrderActor` from `@openprim/commerce-orders`, which can have a `vendorId` |
  | `type CheckoutUser` from `@openprim/commerce-checkout/paypal` and `/stripe`, `type AffiliateUser` from `@openprim/affiliate` | `type Actor` from `@openprim/util/actor`. `capabilities` is a list or a set |
  | `type PurchaseActor` from `@openprim/commerce-checkout/purchase`, `type ProgramActor` from `@openprim/affiliate/programs` and `/welcome` | `type Actor` from `@openprim/util/actor` |
  | `AdjustmentNotAllowedError`, `isAdjustmentNotAllowedError` from `@openprim/affiliate` | `PermissionDeniedError`, `isPermissionDeniedError` from `@openprim/util/actor` |
  
  **Give these permissions to the people who had `isAdmin`.** Nobody has one by default:
  
  | Permission | For |
  |---|---|
  | `orders.manage` | every order, refunds, parcels, and the purchases of a marketplace |
  | `vendors.manage` | the sellers of a marketplace: their products, commission, terms, payouts and invoices |
  | `affiliate.manage` | the balances of partners, and the partner programs of a marketplace |
  
  - `cancelReadyPurchase` takes `system`, so your timer doesn't need the ID of the buyer.
  - `configureVendorTerms`, `reviewVendor`, `sendVendorPayout` and `reviewReferralWelcome` save who decided. They need a person with a UUID, and refuse `system`.
  - What is saved stays the same, and a call that was made before the update can be repeated after it.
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
- Updated dependencies [6728ee3]
- Updated dependencies [106fd14]
- Updated dependencies [9c83f9d]
- Updated dependencies [89294c9]
- Updated dependencies [0ba6d58]
- Updated dependencies [cb58200]
- Updated dependencies [c19650e]
- Updated dependencies [c1b2ec1]
- Updated dependencies [d46a863]
- Updated dependencies [b3a30c8]
- Updated dependencies [6ec604a]
- Updated dependencies [8d5772a]
- Updated dependencies [05b6517]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/commerce-orders@0.5.0

## 0.2.1

### Patch Changes

- Updated dependencies [942021e]
- Updated dependencies [37b7830]
- Updated dependencies [e06f56a]
- Updated dependencies [942021e]
- Updated dependencies [67bf27f]
  - @openprim/commerce-orders@0.4.0

## 0.2.0

### Minor Changes

- a405a2e: Orders keep more of what the buyer saw. `getOrderById`, `listOrders` and `createOrder` return `createdAt` and `paidAt`, and each line has `title`, `paidMinor` and `taxMinor`. Give them to `createOrder` when you have them. Everything is optional, and old orders have null there.
  
  **There are new columns, so run `pushSchema` or `drizzle-kit generate` and `drizzle-kit migrate` before you deploy this version.** It changes no existing data.
  
  - `createOrder` checks that the amounts of the lines and of shipping add up to the total and the tax, and refuses the order otherwise.
  - `executeRefund` has an exact limit for lines with `paidMinor`. Other lines keep the limit they had.
  - `taxEvidence`, `shippingTaxEvidence` and `taxRef` are saved with the order, for your invoices.
  - `markFulfilled` moves a paid order to `fulfilled`. An order with a refund keeps its status.
  - `commerce-orders-react` restores the new dates, names and amounts, and still works with a server that does not send them.

### Patch Changes

- Updated dependencies [a405a2e]
  - @openprim/commerce-orders@0.3.0

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [858f6e4]
- Updated dependencies [1ef2100]
  - @openprim/commerce-orders@0.2.2

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/commerce-orders@0.2.1

## 0.1.2

### Patch Changes

- Updated dependencies
  - @openprim/commerce-orders@0.2.0

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
  - @openprim/commerce-orders@0.1.3

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.0

#### Minor Changes

- 7e1eb26: Add configured exact per-line discount/tax pricing and explicit net shipping in immutable order snapshots.

#### Patch Changes

- 684b8b9: Expose original status and error guards through a pure contract entrypoint and prevent order browser revival from loading persistence runtime.
- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [cee623c]
- Updated dependencies [684b8b9]
  - `commerce-orders` (0.3.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [889bb72]
  - `commerce-orders` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [a9f2873]
  - `commerce-orders` (0.1.0)
