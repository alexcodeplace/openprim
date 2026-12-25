# @openprim/affiliate

## 0.4.5

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/billing@0.7.2
  - @openprim/db@0.5.5
  - @openprim/ledger@0.3.2
  - @openprim/util@0.8.2

## 0.4.4

### Patch Changes

- Updated dependencies [82d904d]
- Updated dependencies [6c5cf7a]
  - @openprim/util@0.8.0
  - @openprim/billing@0.7.0
  - @openprim/db@0.5.3

## 0.4.3

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/billing@0.6.2
  - @openprim/db@0.5.2

## 0.4.2

### Patch Changes

- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- Updated dependencies [338591b]
- Updated dependencies [d57d0ee]
- Updated dependencies [d556d55]
- Updated dependencies [69bc953]
- Updated dependencies [c144438]
- Updated dependencies [c144438]
- Updated dependencies [9680577]
  - @openprim/util@0.6.1
  - @openprim/billing@0.6.1
  - @openprim/db@0.5.1
  - @openprim/ledger@0.3.1

## 0.4.1

### Patch Changes

- 46962c6: Requests to Anthropic, OpenAI-compatible providers, Brevo, SendGrid and Twilio no longer follow a redirect, so your key and what you send go to the provider alone.
  
  If the `baseUrl` you pass to `openaiCompat` or `anthropic` redirects, for example from `http` to `https`, set it to the final address. Until then each call throws a `FatalError` that says so.

## 0.4.0

### Minor Changes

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
- 3286b35: One way to pay partners, and it works with Stripe: `requestReviewedPayout`, `sendReviewedPayout` and `reconcileReviewedPayout` from `@openprim/affiliate/payouts`. A person approves each payout, and nothing is sent twice when an answer gets lost. `stripe(…)` and `paypal` both know how to send.
  
  **Before you send payouts with this version, stop the servers of the earlier one and run `adoptOldPayouts(db, { currency })` once.** It gives the payouts that are still open their place here. The README says what to do with each group that it returns. Payouts that have ended stay as they are, and no table changes.
  
  | Before | After |
  |---|---|
  | `settlePayout(db, executor, { payoutId })` | `sendReviewedPayout(db, stripe({ … }), { payoutId, approval: { kind: 'manual', actorId } })` from `@openprim/affiliate/payouts` |
  | your own `PayoutExecutor` with `transfers.create` | `stripe({ secretKey, webhookSecret })` from `@openprim/billing/stripe` |
  | a row in `affiliatePayoutsTable` that you insert, and `debitPayoutInTx(tx, userId, payoutId, amountMinor)` | `requestReviewedPayout(db, { payoutId, provider, currency, amountMinor, minimumMinor, recipient, funding })`, or `requestReviewedPayoutInTransaction(tx, …)` |
  | status `approved`, set by your app | gone. Sending is what approves a payout |
  | `sweepStuckPayouts(db, minutes, executor)` | `reconcileReviewedPayout(db, provider, { payoutId })` for each payout that has not ended |
  | `resolveStuckPayout(db, { payoutId, outcome: { status: 'paid', externalRefs } })` | `reconcileReviewedPayout(db, provider, { payoutId, providerRef })` |
  | `resolveStuckPayout(db, { payoutId, outcome: { status: 'not_sent', reason } })` | `releaseUnsentPayout(db, { payoutId })` |
  | `cancelPayout(db, { payoutId })` returns true or false | `cancelReviewedPayout(db, { payoutId, funding })` returns the payout, and throws `PAYOUT_ALREADY_SENT` when it is under way |
  | `debitPayoutInTx`, `restorePayoutDebitInTx`, `verifyPayoutReadyForSettlement`, `ensurePayoutLedgerDebit` from `@openprim/affiliate` | gone. The calls above do it |
  | types `PayoutExecutor`, `PayoutDestination`, `SettlePayoutInput`, `SettlePayoutResult`, `StuckPayoutSweep` | gone. `PayoutProvider` from `@openprim/billing/payouts` |
  | the columns `stripe_transfer_id` and `stripe_payout_id` of `affiliate_payouts` | `provider_ref` of `affiliate_payout_transfers`. The old ones stay for old payouts |
  
  - **Stripe pays out to the partner's bank by the schedule of their account.** If your executor called `payouts.create`, and you set the accounts to manual payouts, set them back to daily.
  - **New for your own providers:** `PayoutProvider` can have `findPayout(request)`, which looks up a payout whose answer was lost.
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

### Patch Changes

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
- Updated dependencies [48fe670]
- Updated dependencies [85297d9]
- Updated dependencies [9c83f9d]
- Updated dependencies [30b9117]
- Updated dependencies [0ba6d58]
- Updated dependencies [20fa67f]
- Updated dependencies [3286b35]
- Updated dependencies [7e1abe8]
- Updated dependencies [a738d00]
- Updated dependencies [c1b2ec1]
- Updated dependencies [d46a863]
- Updated dependencies [6728ee3]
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
  - @openprim/billing@0.6.0
  - @openprim/ledger@0.3.0

## 0.3.0

### Minor Changes

- 5539693: Three calls for the balance of a partner, which apps had to write themselves:
  
  - `reverseCommission` takes a commission back after a refund, all of it or a part, once per refund. It works while the commission is on hold and after that, and leaves a debt when the money is spent. **Call it for every refund. Without it, partners keep the commission for sales that didn't last.**
  - `spendBalance` pays for a purchase with the balance, and returns how much it took.
  - `adjustBalance` corrects a balance by hand, for users with the permission `affiliate.manage`. It saves who did it.
  
  If you wrote entries of the type `refund_clawback` yourself, they count: `reverseCommission` takes back only what is left.
- b30196f: Every package that keeps tables in Postgres can create them now, as the shop packages do:
  
  ```ts
  import { pushSchema } from '@openprim/audit'
  
  await pushSchema(db) // creates what is missing, and can run again
  ```
  
  | Import | Tables |
  | --- | --- |
  | `@openprim/affiliate` | links, referrals, entries, enrollments, payouts, transfers, fraud events |
  | `@openprim/audit` | `audit_log` |
  | `@openprim/auth/engine-custom` | `auth_users`, `user_sessions`, `service_tokens` |
  | `@openprim/auth/api-keys` | `api_keys` |
  | `@openprim/auth/oauth-provider` | `oauth_clients`, `oauth_codes`, `oauth_tokens` |
  | `@openprim/auth/engine-better-auth` | `platform_accounts`, `session`, `account`, `verification`, `jwks` |
  | `@openprim/auth/oidc-provider-better-auth` | the ones of the engine, and the seven for `oauth_…` |
  | `@openprim/entitlements` | `entitlements`, `entitlement_tier_grants` |
  | `@openprim/helpdesk` | `support_messages`, `support_state_transitions`, `support_attachments`, `sla_policies` |
  | `@openprim/jobs/db-poll`, `@openprim/jobs/outbox` | `jobs`, `outbox` |
  | `@openprim/ledger`, `@openprim/ledger/vesting` | `ledger_entries`, `wallet_balances`, `ledger_entry_vesting`, `wallet_vesting` |
  | `@openprim/menus` | `menus`, `menu_items` |
  | `@openprim/notifications/inbox` | `notifications` |
  | `@openprim/record-store/querier` | `record_store` |
  | `@openprim/tenancy/rbac-triad` | `tenancy_roles`, `tenancy_permissions`, `tenancy_role_permissions` |
  
  Several servers can call it at the same moment. It stops with an error before it changes anything in an `auth_users` or `oauth_codes` table that isn't ours.
  
  With Drizzle Kit you don't need it. The functions that return SQL text stay.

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
- Updated dependencies [e79eab1]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [02d5be3]
- Updated dependencies [4a081aa]
- Updated dependencies [64b5a99]
- Updated dependencies [1074e18]
- Updated dependencies [8fb9ccd]
- Updated dependencies [e06f56a]
- Updated dependencies [37b7830]
- Updated dependencies [b30196f]
- Updated dependencies [767e478]
- Updated dependencies [2866930]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/util@0.5.0
  - @openprim/billing@0.5.0
  - @openprim/ledger@0.2.0

## 0.2.3

### Patch Changes

- 62793f9: `drizzle-orm` is now marked as a required peer, because the main entry cannot load without it. You do not have to do anything: `@openprim/db`, which this package installs, already required it.
- Updated dependencies [a20f776]
- Updated dependencies [62793f9]
- Updated dependencies [2d4db51]
  - @openprim/billing@0.4.0
  - @openprim/ledger@0.1.8

## 0.2.2

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [afd3b5e]
- Updated dependencies [afd3b5e]
  - @openprim/billing@0.3.0
  - @openprim/ledger@0.1.7

## 0.2.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/billing@0.2.1
  - @openprim/db@0.3.2
  - @openprim/ledger@0.1.6
  - @openprim/util@0.4.2

## 0.2.0

### Minor Changes

- Payouts are never given back while it is unknown whether the money was sent.
  
  - `sweepStuckPayouts(db, minutes, executor?)` returns `{ reclaimed, unresolved }`. Look the unresolved payouts up at the provider and answer with `resolveStuckPayout`. `not_sent` is accepted a day after the payout started.
  - Your executor has to throw when the outcome is unknown, and return `ok: false` only if no money moved.
  - `settlePayout` checks the enrollment and the balance again and can return `PAYOUT_INACTIVE_ENROLLMENT` or `PAYOUT_FUNDS_CHANGED`. `cancelPayout` gives up a payout that was not sent.
  - `releaseUnsentPayout` frees a reviewed payout that never reached the provider, a day after it was sent off. If it turns out later that it was paid, the reference is stored and `PAYOUT_SENT_AFTER_RELEASE` is thrown.
  - A refund during a payout is taken off the restored balance.

### Patch Changes

- Updated dependencies
  - @openprim/billing@0.2.0

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Update the README.
- Updated dependencies [e099997]
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0
  - @openprim/db@0.3.1
  - @openprim/billing@0.1.3
  - @openprim/ledger@0.1.4

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/db@0.3.0
  - @openprim/util@0.3.0
  - @openprim/billing@0.1.2
  - @openprim/ledger@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0
  - @openprim/db@0.2.0
  - @openprim/billing@0.1.1
  - @openprim/ledger@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.3.4

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `billing` (0.6.2)
  - `ledger` (0.3.3)

### 0.3.3

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `billing` (0.6.1)
  - `ledger` (0.3.2)

### 0.3.2

#### Patch Changes

- d265c67: Share the existing bounded relative URL boundary and support safe same-origin payment continuations without allowing absolute HTTP redirects.
- Updated dependencies [d265c67]
- Updated dependencies [be0fc6b]
- Updated dependencies [ac9a443]
- Updated dependencies [4dc87dd]
  - `util` (0.6.0)
  - `billing` (0.6.0)
  - `db` (0.6.1)

### 0.3.1

#### Patch Changes

- Updated dependencies [04866bc]
- Updated dependencies [5f61547]
- Updated dependencies [6193146]
  - `db` (0.6.0)
  - `ledger` (0.3.1)
  - `billing` (0.5.0)

### 0.3.0

#### Minor Changes

- 4aa7416: Add reusable affiliate membership, consent history, program links and server-timed visitor-bound attribution receipts. The capability preserves existing enrollment and referral engines and does not imply completed purchase reward or payout verification.
- e5e84e9: Expose atomic reviewed-payout request/cancellation composition and a funding-locked source preflight without duplicating provider or ledger orchestration.
- 2533a6b: Compose durable signup attribution, sealed recipient-bound welcome incentives and immutable administrative reviews through existing modules.
- 769f5a2: Connect durable signup attribution to the existing source-verified conversion engine without requiring a surviving browser cookie or creating duplicate legacy earnings.
- 9c00348: Generalize reviewed payouts to explicit affiliate or ledger-account funding without a second payout engine. Account funds preserve currency, source identity, eligibility, and reservations through approval, uncertain outcomes, cancellation, and verified settlement. Add a transactional migration preserving existing affiliate payout rows and unrelated foreign keys, plus native concurrent consumer proof.
  
  The request/cancel contract now carries a discriminated funding source. Existing persisted affiliate requests retain their original source. Deploy the explicit payout-funding migration before using the updated runtime. Account-funded consumers must additionally install the ledger account schema. This pre-1.0 API change does not fabricate affiliate enrollment or convert store credit into cash.
- a315628: Add opt-in required signup screening so incentive composition can hold on unavailable checks while preserving ordinary signup behavior.
- f45b3cd: Add immutable pre-payment program attribution and source-verified purchase rewards through the existing currency-bound ledger accounts, including genuine EARN fraud context, cumulative refund reversal and explicit withdrawal authorization.

#### Patch Changes

- 5cfc433: Compose server-authoritative physical purchases with original stock, promotion, funding, referral and durable outcome records.
- `billing` (0.4.2)

### 0.2.1

#### Patch Changes

- c71b134: Limit the legacy withdrawable sweep to genuine affiliate sources so independent ledger account purposes and currencies are not reinterpreted or overwritten.
- Updated dependencies [c71b134]
  - `ledger` (0.3.0)
  - `billing` (0.4.1)

### 0.2.0

#### Minor Changes

- 2e832cc: Add provider-neutral outgoing payouts on the existing PayPal adapter and an optional reviewed affiliate payout lifecycle. Requests snapshot recipients and currency, reserve funds and require explicit approval. Asynchronous, unclaimed and ambiguous payments remain reserved; reconciliation never submits again. Hosts must migrate the new affiliate_payout_transfers table before using the release, including legacy payout APIs, whose sweeper now excludes reviewed transfers. Automatic approval is explicitly opt-in and disabled by default.

#### Patch Changes

- Updated dependencies [2e832cc]
- Updated dependencies [2e832cc]
  - `ledger` (0.2.4)
  - `billing` (0.4.0)

### 0.1.5

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `ledger` (0.2.3)

### 0.1.4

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
  - `ledger` (0.2.2)

### 0.1.3

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `ledger` (0.2.1)

### 0.1.2

#### Patch Changes

- Updated dependencies [82fa39c]
  - `ledger` (0.2.0)

### 0.1.0

#### Minor Changes

- 1c03aba: New L3 module `affiliate` — referral attribution, host-`CommissionPolicy` commission engine, accrual, payout behind the injected `PayoutExecutor` seam, maturity/withdrawable sweeps, plus `/schema`, `/fraud`, and opt-in `/security` subpaths. Sibling deps (`db`, `ledger`) declared as regular `workspace:^` dependencies; cross-package error identity via structural type-guards (no `instanceof`).
- 70435a5: Initial release of `affiliate` (L3 bolt-on): referral attribution, host-`CommissionPolicy`-driven commission engine, accrual, and payout behind a host `PayoutExecutor` seam, plus opt-in `/fraud` (referral-fraud pipeline + 13 adapters) and `/security` (cloaking, cookie-stuffing, coupon-poaching, brand-keyword, fingerprint, geo, referer, velocity) subpaths.

  Maturity-wallet projection is delegated to `ledger/vesting` — the module owns no credit-ledger/wallet-balance tables of its own; it records a denormalized `affiliate_entries.ownerId` side-row and consumes the ledger vesting capability. Deps: `db`, `ledger`.

#### Patch Changes

- Updated dependencies [1c03aba]
- Updated dependencies [70435a5]
  - `ledger` (0.1.0)
