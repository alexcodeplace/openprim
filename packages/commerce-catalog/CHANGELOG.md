# @openprim/commerce-catalog

## 0.1.6

### Patch Changes

- 79e8fef: Carts keep every change, and small fixes for lists, stock, promotions and seller terms.
  
  - **Cart:** two changes at the same time both count, and a buyer who signs in on two devices at once has one cart. If you have your own `CartStore`, add `update` for that. Without it your store works as before.
  - **Cart:** `merge` of `createDbCartStore` takes over products that the buyer didn't have in their cart. It failed with a duplicate key. When buyers sign in again with their own cart, it stays as it is, and a cart that belongs to another user stays with them. Forget the cart ID in the browser when a buyer signs out.
  - **Catalog:** `listProducts` returns products in the order they were made. Before, one could be on two pages and another on none.
  - **Checkout:** `cart` is required in `CheckoutInput`. `cartId` was never read, and is deprecated. Load the cart on your server and pass it.
  - **Inventory:** `setInventory` without `vendorId` keeps the vendor of the item. **Pass `vendorId: null` if you want to remove it.**
  - **Promotions:** `getPromoByCode` returns `uses` for a promotion with `maxUses`, and `validatePromo` rejects one that is used up, also when you don't pass `globalUses`. For `perUserCap` you still need `userRedemptionCount`.
  - **Marketplace:** `setVendorCommissionRate` throws `VendorTermsError` for a seller with settlement terms. **Change their rate with `configureSellerTerms`.** If a seller's profile fails with `SELLER_INTEGRITY` because their rate was changed alone, set it back to the rate in the terms.
  - **Affiliate:** `getProgramConversion` and `listProgramConversions` give buyers and partners no `signalCodes`, and `FRAUD_HOLD` for everything that a fraud check holds. Administrators see all of it.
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

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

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

### 0.3.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.3.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.3.0

#### Minor Changes

- 7caf0a0: Add copied bounded catalog batch reads and seller-aware public marketplace products with explicit market prices and stable pagination.

#### Patch Changes

- `db` (0.6.1)

### 0.2.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.2.0

#### Minor Changes

- d5e833c: Add a transaction-checked variant lifecycle with stable SKU identities, exact prices and archival. Public reads and new checkout attempts exclude archived variants while committed payment recovery remains stable. Price replacement now requires an active database transaction; variant wire data carries an explicit status.

### 0.1.4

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

- 0b1a962: Candidate-set faceting hook on `listProducts` — `CatalogFilter` gains optional `entityIds?: string[]` (an opaque id allow-list, e.g. from a `fields` facet query); `Page<Product>` gains optional `entityIdsCapped?: boolean`.

  `entityIds` is ANDed with the existing visibility floor (never replaces it — a candidate set may carry private/draft ids), UUID-shape-validated before binding (a malformed id can never reach the `uuid` column → no user-triggerable 500), and bounded by catalog's own `MAX_ENTITY_IDS` safe-`IN` cap (independent of any caller's cap). `undefined` = facet unused (no clause); `[]` or all-invalid = facet used with zero matches (empty page, never all-products).

  `entityIdsCapped` is set `true` ONLY when that cap truncated the candidate set, so a caller can surface "first N" instead of presenting a truncated set as complete — catalog's own truncation signal, independent of any upstream engine's `capped`.

### 0.0.1

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)
