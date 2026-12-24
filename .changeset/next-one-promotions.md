---
"@openprim/commerce-promotions": minor
"@openprim/affiliate": patch
"@openprim/commerce-marketplace": minor
---

One system for promotion codes: `checkPromo`, `redeemPromo` and `releasePromo`. They read the promotion, count its uses, and give a use back when the order fails. Everything comes from `@openprim/commerce-promotions`, and the path `/lifecycle` is gone.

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
