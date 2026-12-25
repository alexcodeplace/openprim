# @openprim/commerce-orders

## 0.6.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/billing@0.7.2
  - @openprim/db@0.5.5
  - @openprim/util@0.8.2

## 0.6.2

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.
- Updated dependencies [b75524c]
  - @openprim/billing@0.7.1
  - @openprim/db@0.5.4
  - @openprim/util@0.8.1

## 0.6.1

### Patch Changes

- Updated dependencies [82d904d]
- Updated dependencies [6c5cf7a]
  - @openprim/util@0.8.0
  - @openprim/billing@0.7.0
  - @openprim/db@0.5.3

## 0.6.0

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
  - @openprim/billing@0.6.2
  - @openprim/db@0.5.2

## 0.5.1

### Patch Changes

- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- 9680577: Several servers can start at the same moment and all call `pushSchema`, or the other installers such as `pushAccountsSchema`. They create the tables one after the other. Inside a transaction of yours, the other servers wait until it has ended, so give every installer in it that transaction and not your `db`.
- Updated dependencies [338591b]
- Updated dependencies [d57d0ee]
- Updated dependencies [d556d55]
- Updated dependencies [69bc953]
- Updated dependencies [c144438]
- Updated dependencies [c144438]
  - @openprim/util@0.6.1
  - @openprim/billing@0.6.1
  - @openprim/db@0.5.1

## 0.5.0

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
- 9c83f9d: The database is given once. `dbLedger(db)` of `@openprim/ledger` is a ledger that knows its database, and every call that books a payment or a refund takes that one value. The checkout doesn't ask for a ledger at all any more: it books in its own `db`. **Update the four packages together.** Entries and keys stay as they are.
  
  | Before | After |
  | --- | --- |
  | `import { appendEntry } from '@openprim/ledger'`, `const ledger = { appendEntry }` | `import { dbLedger } from '@openprim/ledger'`, `const ledger = dbLedger(db)` |
  | `confirmSettlement(chargeKey, payment, { ledger, db })` | `confirmSettlement(chargeKey, payment, { ledger })` |
  | `confirmRefund(refundKey, refund, { ledger, db: tx })` in a transaction, and `confirmRefundFailed` | `confirmRefund(refundKey, refund, { ledger: dbLedger(tx) })` |
  | `settleCharge(request, { provider, ledger, db, intentStore })` | `settleCharge(request, { provider, ledger, intentStore })` |
  | `refundCharge(request, { provider, ledger, db })` | `refundCharge(request, { provider, ledger })` |
  | `reconcileCharge(chargeKey, { …, ledger, db })` | `reconcileCharge(chargeKey, { …, ledger })` |
  | `settleSavedCharge(request, { saved, intentStore, ledger, db })` of `@openprim/billing/saved` | `settleSavedCharge(request, { saved, intentStore, ledger })` |
  | `ingestWebhook(request, { provider, dedupStore, dispatch, ledger, db })` | `ingestWebhook(request, { provider, dedupStore, dispatch, ledger })` |
  | `reconcileOpenCharges({ db, ledger, … })` of `@openprim/billing/store-db`, with `{ appendEntry }` | the same, with `dbLedger(db)` |
  | `CheckoutDeps` of `@openprim/commerce-checkout`: `{ provider, ledger, db, … }` | `{ provider, db, … }` |
  | a ledger of your own: `{ appendEntry: (db, entry) => … }` | `{ append: (entry) => … }`. Hand over every field of `entry` |
  | `LedgerOutdatedError`, `isLedgerOutdatedError` of `@openprim/billing` | gone. `dbLedger(db)` always sees whether a payment or a refund is booked already |
  | types `LedgerSeam`, `LedgerDbBag` of `@openprim/billing` | `Ledger` of `@openprim/ledger`, `LedgerDeps` of `@openprim/billing` |
  | types `SettleChargeDeps<S>`, `ReconcileChargeDeps<S>`, `RefundChargeDeps<S>`, `IngestWebhookDeps<S>`, `SettleSavedChargeDeps<S>` | the same without `<S>` |
  
  **Take care with a transaction:** `dbLedger(db)` inside `db.transaction` books outside of it, also when the rest is undone. Write `dbLedger(tx)` there. TypeScript doesn't see the difference, as it didn't before.
  
  `@openprim/commerce-checkout` needs the tables of the ledger in the same database: `pushSchema` of `@openprim/ledger`. If you passed `{ appendEntry }`, you have them. It brings `@openprim/ledger` with it now.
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
- c1b2ec1: A bank can send a refund back weeks after it succeeded. A purchase from several sellers takes that now, too: the refund is `failed`, its items can be refunded again, and the ledger adds up to zero.
  
  | Before | After |
  | --- | --- |
  | `recordPurchaseRefundOutcome` of `@openprim/commerce-marketplace/purchase` and `recordOrderRefundOutcome` of `@openprim/commerce-orders/finance` refuse a `definite_failure` for a refund that is `executed` | they take it with the provider's ID of that refund: `{ kind: 'definite_failure', provider: 'stripe', code: 'SENT_BACK', providerRef: event.providerRef }`. Without the ID, or with another one, it is refused as before |
  | a `refunded` outcome for a refund that failed is refused | the same, but when it has the ID of the refund that failed, it changes nothing and returns that refund |
  | `confirmRefundFailed(refundKey, refund, { ledger })` books the money back once for each `refundKey` | once for each refund, also when your webhook and your purchase book it under different keys. Pass the whole event |
  | `reconcileMarketplaceEarnings` and `reconcilePurchasePrograms` refuse an order with less refunded than before | what was taken back from sellers and partners stays taken back until the buyer got the money. The new refund takes nothing a second time |
  
  **What you have to do:** handle `refund_failed` in your webhook. The README of `@openprim/commerce-marketplace` has the lines. No table changes.
  
  When a part of the purchase was paid with credit, the outcome is refused with `ORDER_FINANCE_CONFLICT`, and the refund stays `executed`. Pay the buyer the part in money.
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
- Updated dependencies [fa8c2af]
- Updated dependencies [8695031]
- Updated dependencies [d306041]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [6728ee3]
- Updated dependencies [48fe670]
- Updated dependencies [85297d9]
- Updated dependencies [9c83f9d]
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

## 0.4.0

### Minor Changes

- 942021e: `createOrder` works out what it only checked before. Leave out `subtotal`, `tax`, `discount`, `splits`, and the `lineTotal` and `currency` of each line. The sums have to add up to `total`, as before. `splits` is still needed when a line has a `vendorId`.
  
  - A line can have `lineTotal` without `unitPrice`, for a price that the pieces don't divide.
  - With `paid: { chargeRef }` an order starts as `paid`, for money that is there already. A payment can pay for one order only.
  
  Calls that give all fields work as before, and find the orders they made earlier.
- e06f56a: `recordRefund` from `@openprim/commerce-orders/returns` saves a refund that your payment provider has made already, for example on its own site. It sends no money, and saves the same refund once, also when your provider's webhook comes before the answer to `executeRefund`. Orders that belong to a purchase keep using `requestOrderRefund`. An order is `refunded` when its total or more went back.
- 942021e: An order goes back to the status it had when its refund fails at the bank, days after your provider made it.
  
  - **Call the new `recordRefundFailed` of `@openprim/commerce-orders/returns` when your webhook gets `refund_failed`**, next to `confirmRefundFailed`. The refund doesn't count any more, and vouchers and downloads can be used again. Save it with `recordRefund` when you have paid the buyer in another way.
  - `paypalCheckout` and `stripeCheckout` do it by themselves, and tell you through `report` that the buyer still waits. What wasn't delivered yet stays here until you decide.
  - The lines of a purchase keep what the buyer paid for them. So a line with a discount counts as refunded in full once all of that went back. Purchases made before this version stay as they are.
- 67bf27f: A refund ends the voucher or the download it was for, and buyers no longer get the split of an order.
  
  **Vouchers and downloads**
  
  - `redeemVoucher` throws `VoucherRefundedError`, and `issueDownloadToken` throws `DownloadRefundedError`. **Show your own message for them**, with `isVoucherRefundedError` and `isDownloadRefundedError`. While a refund is under way `error.pending` is true, and if the payment provider refuses it, the voucher or download works again.
  - When a part of a line was refunded, the rest stays usable: with one of three vouchers refunded, any two still work.
  - Refunds of a purchase with `requestOrderRefund` count as many units as their money pays back.
  - If your buyers may keep what they have after a refund, pass `allowRefunded: true`.
  - Both functions read the tables of commerce-orders now. If your database doesn't have them, pass `allowRefunded: true`.
  - `refundedUnits` of commerce-orders tells you how many units of each line were refunded.
  
  **Orders**
  
  - `getOrderById` and `listOrders` leave `splits` empty for a buyer. **If your server reads an order as its buyer and uses `splits`, read it with `{ isAdmin: true }`.** Vendors still get their own.
  - The `order` of a purchase has one split with the whole total, and no longer says how the money is shared out. Every version of `@openprim/commerce-checkout-react` reads it. The new one also reads a purchase without splits.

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
- Updated dependencies [e79eab1]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [02d5be3]
- Updated dependencies [64b5a99]
- Updated dependencies [1074e18]
- Updated dependencies [8fb9ccd]
- Updated dependencies [e06f56a]
- Updated dependencies [37b7830]
- Updated dependencies [767e478]
- Updated dependencies [2866930]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/billing@0.5.0

## 0.3.1

### Patch Changes

- 2d4db51: A Stripe refund is booked once in your ledger, also when your app books it after `executeRefund` and from the webhook. Until now it could be booked twice then, because the two used different keys. The refund itself went out once.
  
  **Update all three packages together, everywhere you book refunds.** `confirmRefund` recognises refunds that earlier versions booked, under either key, so an old webhook that arrives again or a repeated `executeRefund` adds nothing. Refunds that are open while you update are fine, too. But as long as an old version runs beside the new one, for example the shop beside a new webhook, a refund can still be booked twice.
  
  **If you did both, look for entries that are already wrong.** The README of `@openprim/commerce-orders` has [a query that finds them](https://github.com/openprim/openprim/tree/main/packages/commerce-orders#find-refunds-that-were-booked-twice) and shows how to correct them. Look at each one first, because a seller's share as high as the refund shows up, too.
  
  What you may need to change:
  
  - Pass the whole result or event to `confirmRefund`, not some of its fields. The new fields `providerChargeId` and `requestKey` help to find an earlier entry without reading the whole ledger.
  - If you book in a transaction at `repeatable read` or `serializable`, it can fail when somebody else has just booked the same refund, instead of booking it twice. Run the whole transaction again when Postgres reports `40001`. `recordOrderRefundOutcome` reports `ORDER_FINANCE_INTEGRITY` then, and you can run it again as well.
  - At these levels, `appendEntry` throws the new `LedgerIsolationError` when it doesn't know all keys of a refund. That happens with only some of the fields, or with the result of a refund that an earlier version finished. Running it again doesn't help, so book the refund outside that transaction.
  - If you book sellers' shares under the same refund, use `appendEntry` for them. `confirmRefund` is for the refund itself, and takes a share as high as the whole refund for it.
  - If your tests use their own stand-in for Stripe, it needs `paymentIntents.retrieve` now. `billing/stripe` reads the payment before it sends a refund. If your API key may not read payments, refunds work as before.
  - If you write your own `ledger` for billing, support the new `sameAs` of `appendEntry`. It holds the other keys of an entry.
  
  A refund of a purchase, which `recordPurchaseRefundOutcome` or `recordOrderRefundOutcome` books, counts once together with the webhook, too.
  
  A refund can still be booked twice when the shop and the webhook both book it, and
  
  - your app sends refunds with a key of its own, or saved the entry under the key of the request,
  - somebody changed the `chargeKey` in the payment's metadata at Stripe afterwards, or
  - the shop's API key may not read payments and the webhook's may.
- Updated dependencies [a20f776]
- Updated dependencies [2d4db51]
  - @openprim/billing@0.4.0

## 0.3.0

### Minor Changes

- a405a2e: Orders keep more of what the buyer saw. `getOrderById`, `listOrders` and `createOrder` return `createdAt` and `paidAt`, and each line has `title`, `paidMinor` and `taxMinor`. Give them to `createOrder` when you have them. Everything is optional, and old orders have null there.
  
  **There are new columns, so run `pushSchema` or `drizzle-kit generate` and `drizzle-kit migrate` before you deploy this version.** It changes no existing data.
  
  - `createOrder` checks that the amounts of the lines and of shipping add up to the total and the tax, and refuses the order otherwise.
  - `executeRefund` has an exact limit for lines with `paidMinor`. Other lines keep the limit they had.
  - `taxEvidence`, `shippingTaxEvidence` and `taxRef` are saved with the order, for your invoices.
  - `markFulfilled` moves a paid order to `fulfilled`. An order with a refund keeps its status.
  - `commerce-orders-react` restores the new dates, names and amounts, and still works with a server that does not send them.

### Patch Changes

- Updated dependencies [fe3045e]
  - @openprim/db@0.3.3

## 0.2.2

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- 858f6e4: Drizzle Kit makes the same indexes as `pushSchema` now. Five were missing from the tables:
  
  - `uq_active_holder` (unique) and `ix_active_sku` on `stock_reservation`
  - `ix_order_line_order` on `order_line`, `ix_refund_intent_order` on `refund_intent`
  - `uq_stock_location_default_per_tenant` (unique) on `stock_location`
  
  If you only use `pushSchema`, nothing changes. If you ran `drizzle-kit push` on tables that `pushSchema` made, it dropped these indexes: run `pushSchema` again after the update.
  
  If you use Drizzle Kit, run `drizzle-kit generate` and `drizzle-kit migrate` after the update. Two of the indexes are unique. If one holder has two open holds for one item, or one tenant has two default locations, the migration fails and changes nothing. The README of commerce-inventory shows how to find and release such holds.
- 1ef2100: `executeRefund` has a limit per line now, also for administrators. Before, only the order total was checked, so 45.00 could go back on a line of 30.00. The limit is the line's own price, and the order's tax and shipping as far as other lines did not use them, so a refund of what the buyer paid is never refused. It throws `RefundExceedsPaidError` with the new `context.orderLineId`.
  
  If your app writes a refund for the whole order on its first line, spread it over the lines. The refund that gives back the last of the order may still be on any line. Nothing changes in the database.
- Updated dependencies [3dd68e8]
- Updated dependencies [afd3b5e]
- Updated dependencies [afd3b5e]
  - @openprim/billing@0.3.0

## 0.2.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c826ae4: Rewrite the description with the words people search npm for.
- Updated dependencies [3dd68e8]
  - @openprim/billing@0.2.1
  - @openprim/db@0.3.2

## 0.2.0

### Minor Changes

- Refund and access fixes. Run `pushSchema` before you deploy: `refund_intent` has the new nullable columns `lines`, `operation_id` and `result_key`.
  
  - A vendor can refund what was paid for their own lines, with their share of tax and discount. The vendor of a whole order can refund all of it.
  - `executeRefund` accepts `operationId`. Pass one per refund, and repeating the call returns the first result. Without it, a repeat of the same lines continues the pending refund.
  - A refund with an unknown outcome is not sent again after 23 hours. Pass your payment provider as `lookup` to `executeRefund` and `reconcileStuckRefunds` to settle it by reading it at the provider. `resolvePendingRefund` lets an administrator end one that the provider does not know.
  - A refund the provider refused for good no longer counts against the order. `reconcileStuckRefunds` returns `next`; pass it as `after` to continue.
  - `getOrderById` and `listOrders` show a vendor their own lines, splits, delivery steps and amounts.
  - `markPaid` returns whether this call made the order paid.
  - `lineRefundStates` tells for each line whether it was refunded in full, in part or not at all, or whether its full refund is pending.

### Patch Changes

- Updated dependencies
  - @openprim/billing@0.2.0

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/billing@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8567d13]
  - @openprim/db@0.3.0
  - @openprim/billing@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0
  - @openprim/billing@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.3.5

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `billing` (0.6.2)

### 0.3.4

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `billing` (0.6.1)

### 0.3.3

#### Patch Changes

- 867edd1: Observe both real-PostgreSQL charge-claim fixture outcomes immediately so the expected losing claim remains asserted without an unhandled rejection. Production charging behavior is unchanged.

### 0.3.2

#### Patch Changes

- Updated dependencies [be0fc6b]
- Updated dependencies [ac9a443]
- Updated dependencies [4dc87dd]
  - `billing` (0.6.0)
  - `db` (0.6.1)

### 0.3.1

#### Patch Changes

- Updated dependencies [04866bc]
- Updated dependencies [6193146]
  - `db` (0.6.0)
  - `billing` (0.5.0)

### 0.3.0

#### Minor Changes

- 5f09180: Add immutable order funding and component-capped split-tender refunds, and isolate managed orders from legacy recovery paths.
- 7e1eb26: Add configured exact per-line discount/tax pricing and explicit net shipping in immutable order snapshots.
- 684b8b9: Expose original status and error guards through a pure contract entrypoint and prevent order browser revival from loading persistence runtime.

#### Patch Changes

- 5cfc433: Compose server-authoritative physical purchases with original stock, promotion, funding, referral and durable outcome records.
- cee623c: Add explicit configured shipping quotes and transaction-safe manual delivery/pickup capabilities, with seller-scoped composition and buyer-confirmed handoff facts.
- `billing` (0.4.2)

### 0.2.0

#### Minor Changes

- 889bb72: Preserve the original checkout identity and payment state across retries after catalog changes, with explicit conflict and legacy-recovery handling.

### 0.1.8

#### Patch Changes

- Updated dependencies [2e832cc]
  - `billing` (0.4.0)

### 0.1.7

#### Patch Changes

- Updated dependencies [af6da2b]
  - `billing` (0.3.0)

### 0.1.6

#### Patch Changes

- Updated dependencies [34cfeef]
  - `billing` (0.2.0)

### 0.1.5

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `billing` (0.1.3)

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
  - `billing` (0.1.2)

### 0.1.3

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `billing` (0.1.1)

### 0.1.2

#### Patch Changes

- Updated dependencies [560a46a]
  - `billing` (0.1.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [b4ea296]
- Updated dependencies [2626769]
  - `billing` (1.0.0)

### 0.1.0

#### Minor Changes

- a9f2873: Re-export `ORDER_STATUSES` and `isOrderStatus` as runtime values from the package barrel (previously only the `OrderStatus` type was exported). Additive, no behavior change — lets wire-boundary consumers (e.g. `commerce-orders-react`'s `reviveOrder`) validate a transported `status` against the canonical status set via the core guard instead of an inline copy that can silently drift.
