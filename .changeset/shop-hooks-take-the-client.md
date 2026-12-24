---
"@openprim/commerce-catalog-react": minor
"@openprim/commerce-orders-react": minor
"@openprim/commerce-reviews-react": minor
"@openprim/commerce-marketplace-react": minor
---

The hooks of a shop take the client as their first argument, so nothing has to stand around a screen. Lists come page by page: `items`, `hasMore` and `loadMore()`. All of them take `initialData`, and what they give back fits into `QueryBoundary` and `DataTable` of `@openprim/ui-primitives`.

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
