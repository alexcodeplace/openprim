# @openprim/commerce-marketplace

## 0.3.4

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/commerce-catalog@0.2.2
  - @openprim/commerce-fulfillment@0.5.4
  - @openprim/commerce-inventory@0.4.3
  - @openprim/commerce-orders@0.6.3
  - @openprim/db@0.5.5
  - @openprim/util@0.8.2

## 0.3.3

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/commerce-fulfillment@0.5.3
  - @openprim/commerce-orders@0.6.1
  - @openprim/db@0.5.3

## 0.3.2

### Patch Changes

- Updated dependencies [6e65578]
- Updated dependencies [a6134be]
  - @openprim/commerce-orders@0.6.0
  - @openprim/util@0.7.0
  - @openprim/commerce-fulfillment@0.5.2
  - @openprim/db@0.5.2

## 0.3.1

### Patch Changes

- c144438: A buyer who left a purchase unpaid can use its promotion code again as soon as that purchase has expired. Before, the code stayed with it until your timer had cancelled it, and a code for the first purchase blocked all others of that kind, too. Keep the timer: it still gives back the buyer's credit.
- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- 9680577: Several servers can start at the same moment and all call `pushSchema`, or the other installers such as `pushAccountsSchema`. They create the tables one after the other. Inside a transaction of yours, the other servers wait until it has ended, so give every installer in it that transaction and not your `db`.
- c144438: `MARKETPLACE_DOCUMENT_UNCONFIGURED` says what is missing. Its `field` is `policy`, `issuer`, `buyerParty`, `purchase` or `saleDocument`, and its message has the details for your log. So you see if a seller has no invoice account yet, or if a rule is missing in your own settings. The code and the status stay the same.
- Updated dependencies [338591b]
- Updated dependencies [d556d55]
- Updated dependencies [69bc953]
- Updated dependencies [9680577]
- Updated dependencies [c144438]
  - @openprim/util@0.6.1
  - @openprim/commerce-catalog@0.2.1
  - @openprim/commerce-fulfillment@0.5.1
  - @openprim/commerce-inventory@0.4.1
  - @openprim/commerce-orders@0.5.1
  - @openprim/db@0.5.1

## 0.3.0

### Minor Changes

- 6728ee3: Payments have their amounts as bigint, like every other package: `5000n` is 50.00 EUR. So nothing has to be converted between an order and its payment any more. What is saved doesn't change, and no table does.
  
  **`JSON.stringify(event)` throws now, because JSON has no bigint.** TypeScript doesn't show it. If you put a payment event, a result or a payment problem into a job, a queue or a log, write `event.amount.toString()` there, and read it with `BigInt()`. The errors with an amount in `context` are the same.
  
  ## Calls
  
  | Before | After |
  | --- | --- |
  | `provider.charge({ chargeKey, amount: 5000, currency })`, and the same in `settleCharge` | `amount: 5000n`. From an order: `amount: order.total`, without `Number()` |
  | `stripe: { connectDestination, applicationFeeAmount: 500 }` in `charge` | `applicationFeeAmount: 500n` |
  | `provider.refund({ refundKey, chargeKey, refundId, amount: 500 })`, and the same in `refundCharge` | `{ …, amount: 500n, currency: 'EUR' }`. `currency` is new and required, and has to be the one of the payment |
  | `payments.refund({ refundKey, providerChargeId, amount: 500 })` of Stripe | `{ …, amount: 500n, currency: 'EUR' }` |
  | `payments.readCharge` and `cancelCharge` of Stripe with `amount: 5000` | `amount: 5000n` |
  | `paypal.captureOrder` and `readCapture` with `amount: 5000` | `amount: 5000n` |
  | `confirmSettlement(chargeKey, { amount: 5000, … }, bag)` | `amount: 5000n` |
  | `confirmRefund` and `confirmRefundFailed(refundKey, { amount: 500, … }, bag)` | `amount: 500n` |
  | `resolveChargeOutcome` answers `{ settled, providerRef, amount: 5000, currency }`, in `reconcileCharge` and `reconcileOpenCharges` | `amount: 5000n` |
  | `settleCheckout(deps, orderId, providerRef, 5000)` | `settleCheckout(deps, orderId, providerRef, 5000n)` |
  | `toMinorUnits(5000)` of `@openprim/billing` | removed. `BigInt(5000)` does the same |
  
  An amount that is no bigint is an error, before anything is saved or sent.
  
  ## What you get
  
  | Before | After |
  | --- | --- |
  | `event.amount` of every webhook event is `5000` | `5000n`. `BigInt(event.amount)` still works, and `event.amount === 5000` is never true |
  | `event.amountMinor` of a settlement from PayPal subscriptions | removed: `event.amount` |
  | `amount` in the results of `charge`, `refund`, `readCharge`, `cancelCharge`, `captureOrder` and `readCapture` | bigint, also in `refundedAmount` and `refunds[].amount` |
  | `paypalEventRefund(event)?.amount` | bigint |
  | `onLatePayment({ order, providerRef, amount, currency })` and `onProblem({ kind, amount, … })` | `amount` is a bigint |
  | `dispatch.request.amount` of `claimPurchaseCharge` in `@openprim/commerce-marketplace/purchase` | bigint |
  | `error.context.amount` of `ChargeConflictError` and `RefundExceedsPaidError` | bigint |
  | `error.context.value` of `InvalidAmountError` | a text, such as `'-1'` |
  
  ## What you write yourself
  
  | Before | After |
  | --- | --- |
  | a `refund` function for `executeRefund` and `reconcileStuckRefunds` gets `{ refundKey, chargeKey, refundId, amount: 500 }` | it gets `amount: 500n` and also `currency`. It answers with `amount: 500n` |
  | an `IntentStore` of your own gets `claimIntent(chargeKey, { amount: 5000, currency })` | it gets `amount: 5000n`, and gives a bigint back from `claimIntent` and `listUnsettledIntents`. A column with BIGINT stays: with Drizzle, declare it as `bigint('amount', { mode: 'bigint' })` |
  | a `PaymentProvider` or `onePerCart` of your own | gets and gives every amount as bigint. A provider can have `checkAmount(amount, currency)`, which throws for an amount that it can never take |
  | `plainAmount(amount, 'a hold')` and `money(amount, currency)` of `@openprim/billing/holds` | gone. `holdProvider` checks the amount before it calls you, and `Number(amount)` makes a plain number for your provider |
  | `chargeIntents` of `@openprim/billing/store-db`: `row.amount` is `5000` | `5000n`. The column is the same |
  
  `HoldRequest` and `SavedChargeRequest` had bigint already. Holds and saved payment methods don't change.
  
  Orders above 90 trillion in the smallest unit were refused before. Now only the providers have a limit.
- 106fd14: Some amounts a payment provider can never take, such as 5.001 KWD at Stripe. A purchase from several sellers and `executeRefund` ask the provider now before anything is saved. For this they need your provider:
  
  | Before | After |
  | --- | --- |
  | `preparePurchase` makes the order, and the charge fails | with `payments: [payments]` in the `PurchaseComposition` there is no order, and you get `PURCHASE_UNAVAILABLE` with `field: 'externalMinor'` |
  | `executeRefund(db, user, orderId, lines, payments.refund, { operationId })` saves the refund, and it stays open | with `{ operationId, lookup: payments }` no refund is saved, and you get the error of the provider |
  
  `requestOrderRefund` doesn't know your provider. Call `payments.checkAmount?.(amount, currency)` before it.
- b37a060: The fraud checks ask your app for the partner and the buyer once, in one call. A check that is switched off no longer needs its function, and the settings are a value that you pass.
  
  **`FraudHostStore` from `@openprim/affiliate/fraud`**
  
  | Before | After |
  | --- | --- |
  | `getUserPhoneIndex(id)`, `getUserIdentityRingFields(id)`, `getPhoneBlindIndexes(ids)`, `getUserCardFingerprint(id)`, `listReferrerCardFingerprints(id)` | `users(ids)`, which gives `[{ id, phoneIndex, emailIndex, cardFingerprints }]`. Say null for what you don't know, and leave out users who don't exist |
  | `emailCanonicalIndex` | `emailIndex`, with the same value |
  | `findExistingUserIdByEmailCanonical(email)`, one ID or undefined | `userIdsWithEmail(email)`, all IDs with this address |
  | `countDistinctReferrersForRefereeCardFingerprint(fingerprint, exceptUserId)` | `userIdsWithCard(fingerprint)`, all IDs with this card. Who referred them is in our own tables |
  | `countSignupsByEmailDomainInWindow(domain, hours)` | `signupsByDomain(domain, hours)` |
  | `getPurchaseCreatedAt(purchaseId)` | `purchasedAt(purchaseId)` |
  | `getLinkConversionStats(userId, days)` | `linkStats(userId, days)` |
  | `getFraudConfig()` | gone. Pass `fraudConfig`, see below |
  | types `UserIdentityRingFields`, `PhoneBlindIndexRow`, `LinkConversionStats` | `FraudUser`, `FraudUser`, `LinkStats` |
  
  All of them but `users` are optional now, so TypeScript doesn't tell you when one is missing: `userIdsWithEmail` belongs to the check `email-canonical`, `signupsByDomain` to `email-catchall-domain`, `userIdsWithCard` to `payment-instrument`, `purchasedAt` and `linkStats` to `velocity-conversion`. When a check is on and its function is missing, you get an error that names both.
  
  **Calls**
  
  | Before | After |
  | --- | --- |
  | `bindReferralOnSignup(db, { …, host })` | `bindReferralOnSignup(db, { …, host, fraudConfig })` |
  | `ReferralSettingsNotFoundError`, `isReferralSettingsNotFoundError` | gone. Without `fraudConfig` you get a `FraudContextError` with `field: 'fraudConfig'` |
  | `await isSelfReferral(host, { referrerUserId, refereeUserId })` | `isSelfReferral(await fraudParties(host, { referrerUserId, refereeUserId }))`, with `fraudParties` from `@openprim/affiliate/fraud` |
  | `reconcileProgramConversion(tx, { source, fraudHost }, …)` from `@openprim/affiliate/conversions` | `reconcileProgramConversion(tx, { source, fraudHost, fraudConfig }, …)` from `@openprim/commerce-marketplace/conversions` |
  | `issueReferralWelcome` and `reviewReferralWelcome` with `{ source, fraudHost }` from `@openprim/affiliate/welcome` | with `{ source, fraudHost, fraudConfig }` from `@openprim/commerce-marketplace/welcome` |
  | `fraudHost` in the `PurchaseComposition` of `@openprim/commerce-checkout/purchase` | `fraudHost` and `fraudConfig` in the one of `@openprim/commerce-marketplace/purchase`. Leave out both when `programs` is empty and no purchase with a program is left that can still be refunded |
  | `getUserVisitorReference(id)` in `ProgramFraudHostStore` | `visitorRef` in what `users(ids)` gives |
  
  **Checks of your own, with `registerAdapter`**
  
  | Before | After |
  | --- | --- |
  | `ctx.referrerUserId`, `ctx.refereeUserId` at `EARN` | `ctx.referrer.id`, `ctx.referee.id` |
  | `ctx.cardFingerprintReferrer`, `ctx.cardFingerprintReferee` | `ctx.referrer.cardFingerprints`, `ctx.referee.cardFingerprints` |
  | `ctx.referrerEmailCanonical`, `ctx.refereeEmailCanonical` | `ctx.referrer.emailIndex`, `ctx.referee.emailIndex` |
  | `ctx.refereeEmail`, `ctx.refereePhone` at `EARN` | gone, nothing filled them. At `SIGNUP` they stay |
  | `ProgramEarnCtx` with `evidence` and `countBuyersWithIp`, when you run the checks for a program yourself | also `countReferrersOf(userIds)` |
  | a check that calls `ctx.host.getPurchaseCreatedAt(…)`, for example | `needs: ['purchasedAt']` next to `key` and `points`, and `ctx.host.purchasedAt!(…)`. Then an app without that function gets an error that names it |
  
  What the checks find differently:
  
  - `payment-instrument` looks at all cards of the buyer, not only at the first one.
  - `hashIp` from `@openprim/affiliate/security` counts an IPv6 address by its /64 network, because one visitor can take a new address in it for every request. Hashes of IPv6 addresses that are saved already don't match new ones. The checks look back only a short time, so you have nothing to do.
  - `email-canonical` finds an earlier account with the same address also when your app names the new account first.
  - When `users` fails while a commission is booked, `processReferralEarn` throws and nothing is saved, so the next try can book it. Before, some of these errors put the referral on hold.
  - A reward that waits with the reason `FRAUD_CONFIG_MISSING` is checked again when you reconcile it. New rewards don't get this reason.
  
  The tables stay as they are.
- de0c75b: **The table `referral_links` has a new column, `disabled_by_admin_at`.** Add it before the new version runs: `pushSchema` of `@openprim/affiliate` does it, and so does `pushProgramsSchema` of `@openprim/commerce-marketplace/programs`. With Drizzle Kit, generate a migration.
  
  | Before | After |
  | --- | --- |
  | `setProgramLinkActive` switches a link on for its owner in every case | a link that somebody with `affiliate.manage` switched off is switched on again only by somebody with that permission. The owner gets `PROGRAM_FORBIDDEN` |
  | `getProgramConversion`, `getPurchaseProgramResults` and `freezeSignupReferralConversion` give everybody the same fields | the buyer gets a `BuyerProgramConversion`, without `beneficiaryUserId`, `nominalMinor`, `creditedMinor`, `reversedMinor`, `accountId` and `creditId`. The partner and `affiliate.manage` get all of them, and with `getPurchaseProgramResults` also `orders.manage` |
  | type `ProgramConversion` from these three calls | `ProgramConversionView`, where these six fields are optional |
  | `getReferralWelcome` and `issueReferralWelcome` tell the customer `FRAUD_HOLD` or `FRAUD_BLOCK` | the customer gets `bindingState: 'held'`, `incentiveState: 'pending'` and `FRAUD_HOLD` for both, and `referralId: null`. `affiliate.manage` sees which one it is |
  
  - Links that are off now stay off, and count as switched off by their owner. If you switched one off for a partner, call `setProgramLinkActive` with `active: false` once more.
  - With `@openprim/affiliate` alone, you set `active` of a link yourself. Set `disabledByAdminAt` too when it wasn't the owner, and look at it before you let the owner switch the link on.
  - `@openprim/affiliate-react` takes a held welcome without a `referralId`.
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
- 0ba6d58: The locks in your database begin with the name of their package, such as `@openprim/commerce-cart:cart …`, so none of them can meet one of yours.
  
  **Stop the servers of the earlier version before you start this one.** They lock by the older names, so the two don't wait for each other. While both run, a change to a cart can get lost when another one comes at the same moment, one payment can get two orders from `createOrder` with `paid`, and a ledger entry with `sameAs` can be booked twice.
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
- c1b2ec1: A bank can send a refund back weeks after it succeeded. A purchase from several sellers takes that now, too: the refund is `failed`, its items can be refunded again, and the ledger adds up to zero.
  
  | Before | After |
  | --- | --- |
  | `recordPurchaseRefundOutcome` of `@openprim/commerce-marketplace/purchase` and `recordOrderRefundOutcome` of `@openprim/commerce-orders/finance` refuse a `definite_failure` for a refund that is `executed` | they take it with the provider's ID of that refund: `{ kind: 'definite_failure', provider: 'stripe', code: 'SENT_BACK', providerRef: event.providerRef }`. Without the ID, or with another one, it is refused as before |
  | a `refunded` outcome for a refund that failed is refused | the same, but when it has the ID of the refund that failed, it changes nothing and returns that refund |
  | `confirmRefundFailed(refundKey, refund, { ledger })` books the money back once for each `refundKey` | once for each refund, also when your webhook and your purchase book it under different keys. Pass the whole event |
  | `reconcileMarketplaceEarnings` and `reconcilePurchasePrograms` refuse an order with less refunded than before | what was taken back from sellers and partners stays taken back until the buyer got the money. The new refund takes nothing a second time |
  
  **What you have to do:** handle `refund_failed` in your webhook. The README of `@openprim/commerce-marketplace` has the lines. No table changes.
  
  When a part of the purchase was paid with credit, the outcome is refused with `ORDER_FINANCE_CONFLICT`, and the refund stays `executed`. Pay the buyer the part in money.
- d46a863: `@openprim/billing` and `@openprim/commerce-marketplace` use the new names in `@openprim/db` and `@openprim/util`. **Update `@openprim/db` and `@openprim/util` together with them.** Hashes that are saved, such as those of pickup proofs and of long webhook claims, stay valid.
  
  While servers of the earlier version still run, `applyVendor` doesn't wait for an application of the same user on one of them. Nobody becomes a seller twice, because the table allows one for each user: the second call fails, and can be repeated.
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

- c19650e: `markPaid` and `failOrder` say what happened, and take an order that nobody has started to pay. So you no longer read and lock the order first.
  
  | Before | After |
  | --- | --- |
  | `await failOrder(tx, orderId, reason)` returns nothing | true when this call ended the order, and false when it was paid or had ended before |
  | `failOrder` for a paid, refunded, delivered or cancelled order throws `OrderNotChargeableError` | returns false, and changes nothing |
  | `failOrder` for an order that is `pending` throws | the order fails, and returns true |
  | `claimForCharge(tx, orderId)`, then `markPaid(tx, orderId, paymentId)`, for money that came without a checkout | `markPaid(tx, orderId, paymentId)` |
  | `markPaid` for an order that is `pending` throws `OrderNotChargeableError` | the order is paid, and returns true |
  | `failCheckout(deps, orderId, reason)` of `@openprim/commerce-checkout` for an order that is `pending` returns false | the order fails, `onFail` runs, and it returns true |
  
  **Do you give something back after `failOrder`, such as stock? Do it only when it returns true.** It threw for a paid order before, so the lines after it didn't run. TypeScript doesn't show this.
  
  `tx` in `onSettle` and `onFail` of the checkout has the type `PostgresTransaction`, so `consume(tx, …)`, `release(tx, …)` and `releasePromo(tx, …)` take it without a cast. Functions that you wrote for `Transaction` still fit.
  
  Money that comes for an order that has ended still throws in `markPaid`, and the checkout still hands it to `onLatePayment` or `onProblem`.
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
- Updated dependencies [fa8c2af]
- Updated dependencies [8695031]
- Updated dependencies [d306041]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [6728ee3]
- Updated dependencies [106fd14]
- Updated dependencies [30b9117]
- Updated dependencies [85297d9]
- Updated dependencies [9c83f9d]
- Updated dependencies [89294c9]
- Updated dependencies [0ba6d58]
- Updated dependencies [c6587c9]
- Updated dependencies [cb58200]
- Updated dependencies [c19650e]
- Updated dependencies [6451e34]
- Updated dependencies [c1b2ec1]
- Updated dependencies [d46a863]
- Updated dependencies [0ba6d58]
- Updated dependencies [e297137]
- Updated dependencies [b3a30c8]
- Updated dependencies [ec20322]
- Updated dependencies [ed8b69f]
- Updated dependencies [6ec604a]
- Updated dependencies [064afb1]
- Updated dependencies [e09e69c]
- Updated dependencies [8d5772a]
- Updated dependencies [3d6782b]
- Updated dependencies [05b6517]
- Updated dependencies [7d1405f]
- Updated dependencies [468f53e]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/db@0.5.0
  - @openprim/commerce-orders@0.5.0
  - @openprim/commerce-catalog@0.2.0
  - @openprim/commerce-fulfillment@0.5.0
  - @openprim/commerce-inventory@0.4.0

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
- Updated dependencies [79e8fef]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [942021e]
- Updated dependencies [37b7830]
- Updated dependencies [e06f56a]
- Updated dependencies [942021e]
- Updated dependencies [67bf27f]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/commerce-catalog@0.1.6
  - @openprim/commerce-inventory@0.3.0
  - @openprim/commerce-orders@0.4.0
  - @openprim/commerce-fulfillment@0.4.0

## 0.1.8

### Patch Changes

- Updated dependencies [bc88422]
- Updated dependencies [2d4db51]
  - @openprim/commerce-fulfillment@0.3.0
  - @openprim/commerce-orders@0.3.1

## 0.1.7

### Patch Changes

- Updated dependencies [122580c]
- Updated dependencies [a405a2e]
- Updated dependencies [4965022]
- Updated dependencies [5e66418]
- Updated dependencies [fe3045e]
  - @openprim/commerce-fulfillment@0.2.0
  - @openprim/commerce-orders@0.3.0
  - @openprim/commerce-inventory@0.2.0
  - @openprim/db@0.3.3

## 0.1.6

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [858f6e4]
- Updated dependencies [1ef2100]
  - @openprim/commerce-catalog@0.1.5
  - @openprim/commerce-fulfillment@0.1.6
  - @openprim/commerce-inventory@0.1.5
  - @openprim/commerce-orders@0.2.2

## 0.1.5

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/commerce-catalog@0.1.4
  - @openprim/commerce-fulfillment@0.1.5
  - @openprim/commerce-inventory@0.1.4
  - @openprim/commerce-orders@0.2.1
  - @openprim/db@0.3.2

## 0.1.4

### Patch Changes

- - Older payout details that arrive late do not replace newer ones.
  - Approving and suspending a seller at the same moment cannot overwrite each other.
  - `getVendorOrders` shows a vendor their own part of each order.
- Updated dependencies
- Updated dependencies
  - @openprim/commerce-fulfillment@0.1.4
  - @openprim/commerce-orders@0.2.0

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/commerce-catalog@0.1.3
  - @openprim/commerce-fulfillment@0.1.3
  - @openprim/commerce-inventory@0.1.3
  - @openprim/commerce-orders@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0
  - @openprim/commerce-catalog@0.1.2
  - @openprim/commerce-fulfillment@0.1.2
  - @openprim/commerce-inventory@0.1.2
  - @openprim/commerce-orders@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0
  - @openprim/commerce-fulfillment@0.1.1
  - @openprim/commerce-catalog@0.1.1
  - @openprim/commerce-inventory@0.1.1
  - @openprim/commerce-orders@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.4.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `commerce-catalog` (0.3.2)
  - `commerce-fulfillment` (0.1.4)
  - `commerce-inventory` (0.2.3)
  - `commerce-orders` (0.3.5)

### 0.4.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `commerce-catalog` (0.3.1)
  - `commerce-fulfillment` (0.1.3)
  - `commerce-inventory` (0.2.2)
  - `commerce-orders` (0.3.4)

### 0.4.0

#### Minor Changes

- 24d17e0: Allow a captured host policy check after original seller funding validation, within the existing payout claim. Default behavior and native financial invariants remain unchanged.
  
  Expose explicit bounded administrator review reads using the existing verified native seller-payout projection; owner-only reads remain unchanged.

### 0.3.0

#### Minor Changes

- 7caf0a0: Add copied bounded catalog batch reads and seller-aware public marketplace products with explicit market prices and stable pagination.

#### Patch Changes

- f014ef8: Support the public catalog read contract in genuine Platform transactions without changing visibility or hydration.
- cd36b8b: Preserve the known public promotion lifecycle error through the document-composed purchase boundary instead of masking a rejected offer as an internal failure.
- Updated dependencies [7caf0a0]
  - `commerce-catalog` (0.3.0)
  - `commerce-fulfillment` (0.1.2)
  - `db` (0.6.1)
  - `commerce-orders` (0.3.2)

### 0.2.1

#### Patch Changes

- 5f61547: Declare composite foreign-key targets as native table unique constraints so standard generated PostgreSQL migrations create them before foreign keys. Preserve existing key names, columns and all financial operations.
- Updated dependencies [04866bc]
  - `db` (0.6.0)
  - `commerce-catalog` (0.2.1)
  - `commerce-fulfillment` (0.1.1)
  - `commerce-inventory` (0.2.1)
  - `commerce-orders` (0.3.1)

### 0.2.0

#### Minor Changes

- cee623c: Add explicit configured shipping quotes and transaction-safe manual delivery/pickup capabilities, with seller-scoped composition and buyer-confirmed handoff facts.
- 7617971: Bind marketplace invoice and credit-note preparation to the original issuer, customer and verified purchase/refund source.
- 1b6a9c5: Compose original seller earnings, refund reversals and verified destinations through the existing currency-bound accounts and reviewed payout lifecycle.
- a917cb1: Add owner-scoped seller configuration and immutable settlement terms, with preserved original policy and per-seller payment/refund/confirmation source facts.

#### Patch Changes

- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [cee623c]
- Updated dependencies [2329db9]
- Updated dependencies [684b8b9]
  - `commerce-orders` (0.3.0)
  - `commerce-inventory` (0.2.0)
  - `commerce-fulfillment` (0.1.0)

### 0.1.0

#### Minor Changes

- d5e833c: Add a seller-owned atomic listing capability composing catalog variants and existing inventory. Validate ownership on each resource, preserve SKU identity, reject stock edits below buyer commitments and contain failures within authentic database transactions. Update dependent wire fixtures for explicit variant status.

#### Patch Changes

- Updated dependencies [889bb72]
- Updated dependencies [d5e833c]
- Updated dependencies [d5e833c]
  - `commerce-orders` (0.2.0)
  - `commerce-inventory` (0.1.0)
  - `commerce-catalog` (0.2.0)

### 0.0.4

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `commerce-catalog` (0.1.3)
  - `commerce-orders` (0.1.5)

### 0.0.3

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
- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.
- Updated dependencies [1fd8651]
  - `db` (0.4.0)
  - `commerce-orders` (0.1.4)
  - `commerce-catalog` (0.1.2)

### 0.0.2

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `commerce-catalog` (0.1.1)
  - `commerce-orders` (0.1.3)

### 0.0.1

#### Patch Changes

- Updated dependencies [0b1a962]
- Updated dependencies [a9f2873]
  - `commerce-catalog` (0.1.0)
  - `commerce-orders` (0.1.0)
