# @openprim/commerce-cart

## 0.3.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/db@0.5.5

## 0.3.2

### Patch Changes

- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- 9680577: Several servers can start at the same moment and all call `pushSchema`, or the other installers such as `pushAccountsSchema`. They create the tables one after the other. Inside a transaction of yours, the other servers wait until it has ended, so give every installer in it that transaction and not your `db`.
- Updated dependencies [69bc953]
  - @openprim/db@0.5.1

## 0.3.1

### Patch Changes

- 17f64b7: The lines of a cart come in the order in which they were added, every time. So a cart that is loaded again is the same request for `startCheckout` with the same `idempotencyKey`. The tables stay as they are: the ID of a new line begins with the time. Lines that are in a cart already have a fixed order, too, but not the one in which they were added.

## 0.3.0

### Minor Changes

- 0ba6d58: The locks in your database begin with the name of their package, such as `@openprim/commerce-cart:cart …`, so none of them can meet one of yours.
  
  **Stop the servers of the earlier version before you start this one.** They lock by the older names, so the two don't wait for each other. While both run, a change to a cart can get lost when another one comes at the same moment, one payment can get two orders from `createOrder` with `paid`, and a ledger entry with `sameAs` can be booked twice.
- 6da6415: One cart. It finds the cart of a user by the user, and a change names the product instead of a line. The browser sends no price any more.
  
  | Before | After |
  |---|---|
  | `createDbCartStore(db)` from `@openprim/commerce-cart/store-db` | `dbCart(db)`, same path |
  | `store.load(cartId)` | `store.load({ userId })` for a user who is signed in, `store.load({ cartId })` for a guest |
  | `applyToCart(store, cartId, action)` | `applyToCart(store, { userId }, action)` or `applyToCart(store, { cartId }, action)` |
  | `store.update(cartId, (cart) => …)` with `cart` null for a new one | `store.update({ userId }, (cart) => …)` with an empty cart for a new one |
  | `store.save(cart)` | `store.update(owner, () => cart)`. The cart of `owner` keeps its ID |
  | your own `CartStore` with `load(cartId)`, `save(cart)` and an optional `update` | `load(owner)`, `update(owner, change)` and `merge`, all three required |
  | `{ type: 'setQty', lineId, qty }` | `{ type: 'setQty', variantId, qty }` |
  | `{ type: 'removeLine', lineId }` | `{ type: 'removeLine', variantId }` |
  | `CartValidationError` with `field: 'lineId'` | `field: 'variantId'` |
  | `getOwnedCart(tx, { ownerRef, scopeKey, currency })` from `@openprim/commerce-cart/ownership` | `dbCart(tx).load({ userId })` |
  | `mutateOwnedCart(tx, scope, { operationId, expectedRevision, action })` | `applyToCart(dbCart(tx), { userId }, action)` |
  | `adoptOwnedCart(tx, { source, target, … })` from `@openprim/commerce-cart/ownership/adoption` | `dbCart(tx).merge(guestCartId, userId)` |
  | `pushOwnedCartSchema`, `pushCartAdoptionSchema`, `ownedCart`, `ownedCartOperation`, `ownedCartSchema`, `cartAdoption`, `cartAdoptionSchema` | gone. `pushSchema` and `cartSchema` from `@openprim/commerce-cart/store-db` |
  | `OwnedCartError`, `isOwnedCartError`, and the types `OwnedCart`, `OwnedCartScope`, `OwnedCartMutation`, `OwnedCartErrorCode`, `OwnedCartSchema`, `OwnedCartAdoption`, `CartAdoptionSchema` | gone |
  | **React:** `addLine({ variantId, qty, price, vendorId })` | `addLine({ variantId, qty })` |
  | `setQty(lineId, qty)`, `removeLine(lineId)` | `setQty(variantId, qty)`, `removeLine(variantId)` |
  | `CartClient.apply(action: CartAction)` | `CartClient.apply(request: CartRequest)`. Your route adds the price and the seller |
  | `CartClient.getCart()` always returns a cart | it can return null, as `load` does for a new visitor |
  | type `CartAction` from `@openprim/commerce-cart-react` | from `@openprim/commerce-cart` |
  | `OwnedCartProvider`, `useOwnedCart`, `reviveOwnedCart` from `@openprim/commerce-cart-react/ownership` | `CartProvider`, `useCart` with `useCartActions`, `reviveCart` from `@openprim/commerce-cart-react` |
  | `OwnedCartBindingError`, `isOwnedCartBindingError`, and the types `OwnedCartBindingErrorCode`, `OwnedCartCommand`, `OwnedCartBrowserClient`, `OwnedCartProviderProps`, `OwnedCartBindingState` | gone |
  
  - **Carts that are saved stay.** Run `pushSchema` or your migrations: there are two new indexes, `cart_user_id_idx` and `cart_line_cart_id_idx`.
  - **A cart ID opens only the cart of a guest.** If you kept the ID of a user's cart, load it with `{ userId }`.
  - **A user with two carts sees the older one.** Two sign-ins at the same moment could make a second one before. `merge(cartId, userId)` with the ID of the other one brings both together.
  - **Did you use `/ownership`?** Do three things before the new version runs:
    1. Give the carts to their users. Leave out owners that stand for guests. If a user had carts in several scopes, the oldest one counts:
  
       ```sql
       UPDATE cart SET user_id = owned_cart.owner_ref FROM owned_cart
       WHERE owned_cart.cart_id = cart.id AND cart.user_id IS NULL;
       ```
    2. Keep the `cart_id` of each guest where their cookie finds it. The new version knows guests by that ID, and not by an `ownerRef`.
    3. Drop `cart_adoption`, `owned_cart_operation` and `owned_cart`, in this order. While `owned_cart` points to a guest's cart, `merge` can't take that cart over, and the sign-in fails.
  - A write is not remembered by a key of yours any more. When the answer to an `addLine` gets lost, load the cart before you send it again.

### Patch Changes

- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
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

- 79e8fef: Carts keep every change, and small fixes for lists, stock, promotions and seller terms.
  
  - **Cart:** two changes at the same time both count, and a buyer who signs in on two devices at once has one cart. If you have your own `CartStore`, add `update` for that. Without it your store works as before.
  - **Cart:** `merge` of `createDbCartStore` takes over products that the buyer didn't have in their cart. It failed with a duplicate key. When buyers sign in again with their own cart, it stays as it is, and a cart that belongs to another user stays with them. Forget the cart ID in the browser when a buyer signs out.
  - **Catalog:** `listProducts` returns products in the order they were made. Before, one could be on two pages and another on none.
  - **Checkout:** `cart` is required in `CheckoutInput`. `cartId` was never read, and is deprecated. Load the cart on your server and pass it.
  - **Inventory:** `setInventory` without `vendorId` keeps the vendor of the item. **Pass `vendorId: null` if you want to remove it.**
  - **Promotions:** `getPromoByCode` returns `uses` for a promotion with `maxUses`, and `validatePromo` rejects one that is used up, also when you don't pass `globalUses`. For `perUserCap` you still need `userRedemptionCount`.
  - **Marketplace:** `setVendorCommissionRate` throws `VendorTermsError` for a seller with settlement terms. **Change their rate with `configureSellerTerms`.** If a seller's profile fails with `SELLER_INTEGRITY` because their rate was changed alone, set it back to the rate in the terms.
  - **Affiliate:** `getProgramConversion` and `listProgramConversions` give buyers and partners no `signalCodes`, and `FRAUD_HOLD` for everything that a fraud check holds. Administrators see all of it.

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

### 0.1.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.1.0

#### Minor Changes

- a4dc9df: Add owner-scoped revision and idempotent mutation composition over the original cart reducer and database store.
- b82bab3: Add optional owner-scoped cart adoption with exact original intent replay, stable two-owner locks and atomic source/target revisions.

#### Patch Changes

- `db` (0.6.1)

### 0.0.4

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.0.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.0.2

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

### 0.0.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
