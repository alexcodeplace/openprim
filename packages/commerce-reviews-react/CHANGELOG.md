# @openprim/commerce-reviews-react

## 0.3.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/commerce-reviews@0.1.9
  - @openprim/util@0.8.2

## 0.3.2

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0

## 0.3.1

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0

## 0.3.0

### Minor Changes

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
- Updated dependencies [89294c9]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/commerce-reviews@0.1.7

## 0.2.0

### Minor Changes

- 29ec9a9: Dialogs open in the middle, the layout components have gaps, buttons take your accent, and more fixes in the interface packages. Update them together.
  
  **How it looks**
  
  - `DialogContent` opens in the middle of the screen, with padding, and scrolls when it is too long. Before, it had no position, and its own backdrop caught the clicks. Menus, lists and tooltips open above it.
  - `ui-tokens` has the spacing that `Stack`, `Grid`, `Cluster`, `Container`, `Divider`, `ScrollArea` and `AspectRatio` ask for: `--openprim-space-1` to `--openprim-space-24`. Without it their gaps and padding were zero.
  - `Grid` counts its columns by its own width. It had one column unless another layout component was around it.
  - The focus outline has the width and color of your tokens. The browser's own outline showed before.
  - `themeToCss` mixes the accent shades from your palette. Buttons, tabs and lists were always indigo. The default palette stays as it is.
  
  **How it works**
  
  - `SelectTrigger` and `RadioGroup` take the label, hint, error and `required` of their `Field`.
  - `Calendar` gives `onSelect` the day that was clicked, also for a range or several days. It gave the end of the range or the last day, for example when somebody clicked before the start.
  - `toast()` returns the ID that `dismiss` takes.
  - The notification list says that loading failed and offers another try, and the keyboard stays there. It said that there was nothing. When "Mark read" fails, it says so. The bell follows the list when both get the same `client`.
  - Reviews keep their `purchaseId` when your server sends it. Its type is now optional, because a public list can leave it out.
  - Entries from `useContentList` and after saving have real dates, as their type says, also when your client passes on JSON.
  - Names for screen readers and voice control contain the text that people see: calendar days, "H2" in the editor, "Notifications, 1 unread", "Mark read", "Move up", "Move down", "Remove field", "Parent blocks", "Ancestor blocks" and "Block type".
  
  **What you can remove, or have to look at**
  
  - A position and padding of your own for dialogs. Classes on the child of `<DialogContent asChild>` win over ours. CSS of your own that centers a dialog without `translate` needs `translate: none`.
  - Your own `--openprim-space-*`. They win if they are on `:root` after `base.css`.
  - Your own accent shades. They still win when they come after the CSS of `themeToCss`.
  - Gaps and padding you added because ours were missing. Now you have both.
  - `id` and `aria-*` that you passed to `SelectTrigger` by hand. They win.
  - Tests that look for the old names, for example `Move Summary up`. It is `Move up: Summary` now, and `Mark "Hello" read` is `Mark read: Hello`.

### Patch Changes

- Updated dependencies [37b7830]
  - @openprim/commerce-reviews@0.1.6

## 0.1.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/commerce-reviews@0.1.5

## 0.1.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/commerce-reviews@0.1.4

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/commerce-reviews@0.1.3

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.8

#### Patch Changes

- `commerce-reviews` (0.0.8)

### 0.1.7

#### Patch Changes

- `commerce-reviews` (0.0.7)

### 0.1.6

#### Patch Changes

- `commerce-reviews` (0.0.6)

### 0.1.5

#### Patch Changes

- `commerce-reviews` (0.0.5)

### 0.1.4

#### Patch Changes

- Updated dependencies [801cad3]
  - `commerce-reviews` (0.0.4)

### 0.1.3

#### Patch Changes

- `commerce-reviews` (0.0.3)

### 0.1.2

#### Patch Changes

- Updated dependencies [8abf824]
  - `commerce-reviews` (0.0.2)

### 0.1.1

#### Patch Changes

- Updated dependencies [481d86b]
  - `commerce-reviews` (0.0.1)

### 0.1.0

#### Minor Changes

- c2f710a: Initial release: headless React SSR-seed sibling over commerce-reviews (useReviewList, useRatingAggregate, own-review-optimistic useSubmitReview).
