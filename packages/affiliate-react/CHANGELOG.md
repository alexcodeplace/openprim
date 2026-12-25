# @openprim/affiliate-react

## 0.3.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/util@0.8.2

## 0.3.1

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0

## 0.3.0

### Minor Changes

- 6e65578: These packages no longer depend on other OpenPrim packages that they only took a type from, or didn't use at all:
  
  | Package | No longer depends on |
  |---|---|
  | `affiliate-react` | `affiliate`, `commerce-marketplace`, `ledger`, and with them the catalog, orders and stock packages |
  | `commerce-checkout` | `commerce-cart` |
  | `commerce-checkout-react` | `commerce-orders-react` |
  | `commerce-marketplace-react` | `ledger` |
  | `commerce-orders` | `tax` |
  | `content` | `search` |
  | `inventory` | `ledger` |
  | `notifications` | `mail` |
  
  `commerce-marketplace-react` still brings `ledger` along, through `commerce-marketplace`. The others no longer install what is in their row.
  
  If your app imports one of them, install it yourself, for example `npm install @openprim/mail`. They work together as before. The types have the same shape, and you can import them from the package that uses them: `AccountBalance` and the others from `affiliate-react`, `VendorBalance` from `commerce-marketplace-react/settlement`, `OrderTaxRate` from `commerce-orders/finance`, `ContentSearch` from `content`, and `EmailMessage` from `notifications/email`.

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0

## 0.2.1

### Patch Changes

- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- Updated dependencies [c144438]
- Updated dependencies [338591b]
- Updated dependencies [d556d55]
- Updated dependencies [69bc953]
- Updated dependencies [c144438]
- Updated dependencies [9680577]
- Updated dependencies [c144438]
  - @openprim/commerce-marketplace@0.3.1
  - @openprim/util@0.6.1
  - @openprim/affiliate@0.4.2
  - @openprim/ledger@0.3.1

## 0.2.0

### Minor Changes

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
- ad80ac7: The calls for purchases, sellers and partners throw when they fail, and `error` has the reason, too. So a button that waits for the call knows that it has not worked. You don't have to catch the error when your screen uses `error`. When it does not, your `Button` shows it, or the browser reports it. An answer for somebody who has signed out in the meantime ends as an `AbortError`, which `Button` and `Form` of `@openprim/ui-primitives` leave out.
  
  This is for `usePurchase` and `useVendorSettlement` of `@openprim/commerce-marketplace-react`, and `usePrograms` of `@openprim/affiliate-react`.
  
  | Before | After |
  |---|---|
  | `const purchase = await commit()`, and `null` when it failed | `await commit()` throws. The same for `prepare`, `cancel`, `apply`, `saveShipping`, `requestPayout`, `cancelPayout`, `mature`, `enroll`, `createLink` and `setLinkActive` |
  | `refresh()` | `reload()` |
  | `busy` | `pending` |
  | `needsRefresh` | `needsReload` |
  | `<PurchaseProvider initialResponse={response}>` | `<PurchaseProvider initialData={response}>` |
  | `error.message` is the same as `error.code` | it is a text for the person. `error.code` stays as it is |
  | a second call of `usePrograms` while one is running gives `null` | it throws, with the code `PROGRAM_BINDING_BUSY` |

### Patch Changes

- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [6728ee3]
- Updated dependencies [106fd14]
- Updated dependencies [b37a060]
- Updated dependencies [9c83f9d]
- Updated dependencies [30b9117]
- Updated dependencies [de0c75b]
- Updated dependencies [89294c9]
- Updated dependencies [0ba6d58]
- Updated dependencies [3286b35]
- Updated dependencies [9bed67d]
- Updated dependencies [cb58200]
- Updated dependencies [c19650e]
- Updated dependencies [6451e34]
- Updated dependencies [c1b2ec1]
- Updated dependencies [d46a863]
- Updated dependencies [0ba6d58]
- Updated dependencies [b3a30c8]
- Updated dependencies [6ec604a]
- Updated dependencies [8d5772a]
- Updated dependencies [05b6517]
- Updated dependencies [468f53e]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/commerce-marketplace@0.3.0
  - @openprim/affiliate@0.4.0
  - @openprim/ledger@0.3.0

## 0.1.7

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [79e8fef]
- Updated dependencies [02d5be3]
- Updated dependencies [4a081aa]
- Updated dependencies [5539693]
- Updated dependencies [64b5a99]
- Updated dependencies [37b7830]
- Updated dependencies [b30196f]
  - @openprim/util@0.5.0
  - @openprim/affiliate@0.3.0
  - @openprim/ledger@0.2.0

## 0.1.6

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/affiliate@0.2.2
  - @openprim/ledger@0.1.7

## 0.1.5

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/affiliate@0.2.1
  - @openprim/ledger@0.1.6
  - @openprim/util@0.4.2

## 0.1.4

### Patch Changes

- Updated dependencies
  - @openprim/affiliate@0.2.0

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [e099997]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0
  - @openprim/affiliate@0.1.3
  - @openprim/ledger@0.1.4

## 0.1.2

### Patch Changes

- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/util@0.3.0
  - @openprim/affiliate@0.1.2
  - @openprim/ledger@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0
  - @openprim/affiliate@0.1.1
  - @openprim/ledger@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.1

#### Patch Changes

- d265c67: Share the existing bounded relative URL boundary and support safe same-origin payment continuations without allowing absolute HTTP redirects.
- Updated dependencies [d265c67]
  - `util` (0.6.0)
  - `affiliate` (0.3.2)

### 0.2.0

#### Minor Changes

- cb67226: Add owner-scoped headless program participation, native reward/account views and original-operation recovery for affiliate/referral interfaces.

#### Patch Changes

- Updated dependencies [4aa7416]
- Updated dependencies [5cfc433]
- Updated dependencies [e5e84e9]
- Updated dependencies [2533a6b]
- Updated dependencies [769f5a2]
- Updated dependencies [9c00348]
- Updated dependencies [a315628]
- Updated dependencies [f45b3cd]
  - `affiliate` (0.3.0)
