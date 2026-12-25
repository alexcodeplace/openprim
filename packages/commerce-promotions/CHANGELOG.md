# @openprim/commerce-promotions

## 0.3.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/db@0.5.5

## 0.3.1

### Patch Changes

- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- 9680577: Several servers can start at the same moment and all call `pushSchema`, or the other installers such as `pushAccountsSchema`. They create the tables one after the other. Inside a transaction of yours, the other servers wait until it has ended, so give every installer in it that transaction and not your `db`.
- Updated dependencies [69bc953]
  - @openprim/db@0.5.1

## 0.3.0

### Minor Changes

- f8b2c99: The ready-made checkouts take promo codes and shipping. Your server works both out, and the page of the cart can ask for the same sums without making an order.
  
  **Before you deploy, run `pushSchema(db)` of `@openprim/commerce-checkout` or your Drizzle migration.** `checkout_request` has a new column, `promo_code`, and without it no checkout starts. It is empty for the orders that you have.
  
  ```ts
  const checkout = stripeCheckout({ db, payments, deliver, shipping: async (tx, { delivery }) => (delivery.service === 'post' ? 490n : null) })
  
  const quote = await checkout.quote({ cart, buyerRef, currency, buyerCountry, promoCode, delivery: { service: 'post' } })
  await checkout.start({ cart, buyerRef, currency, buyerCountry, promoCode, delivery: { service: 'post' }, total: quote.total, idempotencyKey })
  ```
  
  - **New in the input** of `startCheckout`, `stripeCheckout` and `paypalCheckout`: `promoCode`, `delivery`, `isMember` and `total`. All of them are optional, and a request without them works as before.
  - **New in the settings:** `shipping`. Without it, shipping costs nothing, as before.
  - **`TOTAL_CHANGED`** says the new total in `error.total`.
  - **New calls:** `quoteCheckout(deps, input)`, and `quote(input)` of the checkouts for Stripe and PayPal.
  - **The same `idempotencyKey` with another `total`** is a `CheckoutRequestConflictError` while its order waits for the money. Take a new key. In React, throw `OrderIdempotencyConflictError` for the code `CHECKOUT_REQUEST_CONFLICT` in your client, and the next `submit` does that.
  - **A code is used up together with the order,** and comes back when the order fails or when its cart gets a new one. You don't call `releasePromo` for it.
  - **A total of 0 needs no payment.** The order is paid and delivered at once, and `start` returns no `clientSecret`. Before, the provider refused it.
  - **In React,** `submit` takes `promoCode`, `delivery` and `total`. When the total is another one by now, `useCheckout` has the new phase `total_changed` and the new `total`, so the page can show it and ask again. For that, throw `new CheckoutWireError(message, { total })` in your client. Without a `total`, everything is as before.
  
  | Before | After |
  | --- | --- |
  | `validateCheckout({ cart, catalog, currency, priceMode, vatRate })` returns `{ ok: true, lines }` with prices | `validateCheckout({ cart, catalog, currency })` returns `{ ok: true }`. `quoteCheckout(deps, input)` has the sums |
  | `CheckoutPhase` of `@openprim/commerce-checkout-react` has eleven values | also `total_changed` |
  | type `PricedLine` from `@openprim/commerce-checkout` | gone |
  | `CheckoutValidationReason` has seven reasons | also `PROMO_REJECTED`, `DELIVERY_REQUIRED` and `TOTAL_CHANGED` |
  | lines of an order from the checkout have `null` in `paidMinor` and `taxMinor` | what the buyer paid for the line, and the tax in it. So a refund of a line can't be more than that |
  | a percentage of 5.250 KWD is 0.525 KWD, which Stripe refuses | 0.530 KWD. Percentages are rounded to 10 of the smallest unit in BHD, JOD, KWD, OMR and TND, and to 100 in HUF and TWD |
- 9bed67d: One system for promotion codes: `checkPromo`, `redeemPromo` and `releasePromo`. They read the promotion, count its uses, and give a use back when the order fails. Everything comes from `@openprim/commerce-promotions`, and the path `/lifecycle` is gone.
  
  | Before | After |
  |---|---|
  | `getPromoByCode(db, code, vendorId)`, then `validatePromo(promo, context)` and `applyPromo(promo, cart)` | `checkPromo(db, { code, vendorId, userId, cart, isFirstPurchase, isMember })` returns `{ ok: true, promoId, discount }` or `{ ok: false, reason }` |
  | nothing | `checkPromo(db, { …the same, checkoutId })` when the buyer comes back from a checkout that a new one replaces: its use of the code doesn't count |
  | `recordRedemption(tx, promoId, userId)` | `redeemPromo(tx, { …the same, checkoutId })` returns `{ ok: true, promoId, redemptionId, discount }` or `{ ok: false, reason }` |
  | nothing | `releasePromo(tx, checkoutId)` when an order fails: `if (await failOrder(tx, orderId, reason)) await releasePromo(tx, checkoutId)` |
  | `PromoQuotaExhaustedError`, `isPromoQuotaExhaustedError` | `{ ok: false, reason: 'quota_exhausted' }` or `'per_user_cap_reached'` |
  | `validatePromo(promo, { now, userId, cartSubtotal, cartCurrency, lines, globalUses, userRedemptionCount, … })` | `validatePromo(promo, cart, { userId, uses, usesByBuyer, isFirstPurchase, isMember, isAllowlisted, now })`, for promotions that are not in our tables |
  | type `PromoContext` | types `PromoBuyer` and `PromoUsage` |
  | `Promo.uses` | `getPromotion(…)` returns `uses` next to `promotion` |
  | `createPromotion`, `replacePromotion`, `setPromotionActive`, `sealPromotionPolicy`, `getPromotion`, `listPromotions` from `@openprim/commerce-promotions/lifecycle` | the same calls from `@openprim/commerce-promotions` |
  | `promoRecipient`, `promoReservation`, `promoReservationLine` from `/lifecycle` | the same tables from `@openprim/commerce-promotions` |
  | `reservePromotion(tx, reader, { checkoutId, userId, vendorId, code, holdSeconds })` | `redeemPromo(tx, { checkoutId, userId, vendorId, code, cart, isFirstPurchase, isMember })`, without a reader and without an end |
  | `commitPromotion(tx, reader, target)` | gone. The use counts from `redeemPromo` on |
  | `reconcilePromotion(tx, reader, target)`, `releasePromotion(tx, reader, target)` | `releasePromo(tx, checkoutId)` when the order failed, and nothing when it is paid |
  | `getPromotionReservation` | `redeemPromo` with the same `checkoutId` and cart returns the first answer |
  | `listExpiredPromotionReservations` | gone. Give the code back where your order fails |
  | `promotionLifecycleSchema`, `pushPromotionLifecycleSchema(db)` | `promotionsSchema`, `pushSchema(db)` |
  | `PromotionLifecycleError`, `isPromotionLifecycleError`, `error.httpStatus` | `PromotionError`, `isPromotionError`, `error.publicError.status` |
  | codes `PROMOTION_REJECTED` with `error.reason`, and `PROMOTION_EXPIRED` | `{ ok: false, reason }` |
  | code `PROMOTION_INVALID_STATE` | gone |
  | `listPromotions` with an old `nextCursor` | the cursor is a text of another form. Start at the first page |
  | types `PromotionCheckoutReader`, `PromotionCheckoutState`, `PromotionCheckoutFacts`, `PromotionCheckoutIdentity`, `PromotionReservation`, `PromotionReservationTarget`, `PromotionReservationState`, `PromotionReservationCursor`, `ReservePromotionInput`, `ListExpiredPromotionReservationsInput`, `ExpiredPromotionReservationsPage`, `PromotionLifecycleSchema` | gone |
  | types `PromotionCursor`, `PromotionPage`, `ListPromotionsInput` | gone. The cursor is a text, and `listPromotions` returns `{ items, nextCursor }` |
  | types `PromotionRejectionReason`, `PromotionLifecycleErrorCode` | `PromoRejectReason`, `PromotionErrorCode` |
  | types `PromotionOwner`, `PromotionTarget`, `PromotionDefinition`, `CreatePromotionInput`, `ReplacePromotionInput`, `ManagedPromotion` from `/lifecycle` | the same types from `@openprim/commerce-promotions` |
  
  - **What is saved stays,** with its counters. Run `pushSchema` or your migrations: `promo_recipient`, `promo_reservation` and `promo_reservation_line` are now made for everybody, and `promo_reservation` has one check less for the code and one less for who pays.
  - **A promotion with `allowlistOnly` reads its buyers from `promo_recipient`.** If your app kept that list itself, save it there before you update.
  - **`recordRedemption` throws no more for a use that is too late: look at `ok`.** Do it in the transaction that saves the order.
  - **Did you use `/lifecycle`?** Uses that waited for their payment keep counting. Call `releasePromo(tx, checkoutId)` for each one with the state `reserved` or `committed` whose order has failed.
  - **A promotion ends at `endsAt`,** not a moment after it.
  - **A buyer uses one promotion with `firstPurchaseOnly`, once,** also when it has no `perUserCap` and nobody has paid the order yet. The next `redeemPromo` with this code or another one for a first purchase gives `not_first_purchase`, until `releasePromo` gives the use back.
  - **Purchases of `@openprim/commerce-marketplace`:** a code that doesn't fit is a `PurchaseError` with `PURCHASE_UNAVAILABLE`, the field
    `promotion` and the reason as its message. Before, it was a `PromotionLifecycleError`. **A purchase that nobody pays keeps its code until
    you cancel it,** so run the timer that the README describes.
- 0ba6d58: Stock says `variantId` like the catalog, the cart and the orders, and a promotion has a `percent`. Nothing changes in your tables: the columns `sku_id` and `value_bps` stay, with everything in them, and there is nothing to migrate.
  
  | Before | After |
  | --- | --- |
  | `setInventory(tx, { skuId, quantityTotal, vendorId })` | `setInventory(tx, { variantId, quantityTotal, vendorId })` |
  | `setOwnedInventory(tx, { skuId, vendorId, quantityTotal })` | `setOwnedInventory(tx, { variantId, vendorId, quantityTotal })` |
  | `reserve(tx, { skuId, qty, holderRef, now, ttlMs })` | `reserve(tx, { variantId, qty, holderRef, now, ttlMs })` |
  | `putBack(tx, { key, skuId, qty, reservationId })` or with `soldOn` | `putBack(tx, { key, variantId, qty, reservationId })` |
  | `error.skuId` of `OversoldError`, `InventoryItemNotFoundError` and `ReturnExceedsSoldError` | `error.variantId` |
  | `error.field === 'skuId'` of `InventoryValidationError` and `StockReservationError` | `error.field === 'variantId'` |
  | `inventoryItem.skuId`, `stockReservation.skuId` and `stockReturn.skuId` in your own Drizzle queries | `.variantId` |
  | `skuId` in the types `InventoryItem`, `ReserveArgs`, `OwnedInventoryInput` and `StockReservation`, which `lockReservation` and `getStockReservation` return | `variantId` |
  | `readCommitment` of your `StockCommitmentReader` returns `{ reservationId, holderRef, skuId, qty, state }` | `{ reservationId, holderRef, variantId, qty, state }` |
  | `definition: { kind: 'percentage', valueBps: 1250, … }` for `createPromotion` and `replacePromotion` | `definition: { kind: 'percentage', percent: 12.5, … }`, or `'12.5'` |
  | `promotion.valueBps` from `getPromotion`, `listPromotions` and the other calls | `promotion.percent`, a number |
  | `validatePromo` and `applyPromo` with `{ kind: 'percentage', valueBps: 1000 }` | `{ kind: 'percentage', percent: 10 }` |
  | `error.field === 'valueBps'` of `PromoValidationError` and `PromotionError` | `error.field === 'percent'` |
  
  A percentage has at most two decimals. A `createPromotion` that you repeat after the update with the same `operationId` still finds its promotion.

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
- de03bed: Update the README.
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

### 0.1.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.1.0

#### Minor Changes

- 33077e3: Add a one-way owner-scoped policy seal for promotions promised by composed incentive programs before checkout reservation.
- ee332d4: Add recipient-bound promotion management and durable checkout reservation, commitment and resolution over the existing exact discount and quota primitives.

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

- 2709ce6: Add optional promo max discount and max order caps to commerce promotions, including validation, apply-time percentage clamping, schema/migration support, and row mapping.
