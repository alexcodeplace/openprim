# @openprim/commerce-checkout

## 0.5.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/billing@0.7.2
  - @openprim/commerce-catalog@0.2.2
  - @openprim/commerce-fulfillment@0.5.4
  - @openprim/commerce-orders@0.6.3
  - @openprim/commerce-promotions@0.3.2
  - @openprim/db@0.5.5
  - @openprim/ledger@0.3.2
  - @openprim/tax@0.3.2
  - @openprim/util@0.8.2

## 0.5.2

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.
- Updated dependencies [b75524c]
  - @openprim/billing@0.7.1
  - @openprim/commerce-orders@0.6.2
  - @openprim/db@0.5.4
  - @openprim/util@0.8.1

## 0.5.1

### Patch Changes

- Updated dependencies [82d904d]
- Updated dependencies [6c5cf7a]
  - @openprim/util@0.8.0
  - @openprim/billing@0.7.0
  - @openprim/commerce-fulfillment@0.5.3
  - @openprim/commerce-orders@0.6.1
  - @openprim/db@0.5.3

## 0.5.0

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

- Updated dependencies [6e65578]
- Updated dependencies [a6134be]
  - @openprim/commerce-orders@0.6.0
  - @openprim/util@0.7.0
  - @openprim/commerce-fulfillment@0.5.2
  - @openprim/billing@0.6.2
  - @openprim/db@0.5.2

## 0.4.3

### Patch Changes

- ec073d0: The README takes only what was bought out of the cart. **Did you copy `onSettle` from there?** When a buyer raised the number of a product while they paid, the whole line left the cart. Copy it again, it is under "One cart, one payment".
- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- 9680577: Several servers can start at the same moment and all call `pushSchema`, or the other installers such as `pushAccountsSchema`. They create the tables one after the other. Inside a transaction of yours, the other servers wait until it has ended, so give every installer in it that transaction and not your `db`.
- Updated dependencies [338591b]
- Updated dependencies [d57d0ee]
- Updated dependencies [d556d55]
- Updated dependencies [69bc953]
- Updated dependencies [c144438]
- Updated dependencies [c144438]
- Updated dependencies [9680577]
- Updated dependencies [c144438]
  - @openprim/util@0.6.1
  - @openprim/billing@0.6.1
  - @openprim/commerce-cart@0.3.2
  - @openprim/commerce-catalog@0.2.1
  - @openprim/commerce-fulfillment@0.5.1
  - @openprim/commerce-orders@0.5.1
  - @openprim/commerce-promotions@0.3.1
  - @openprim/tax@0.3.1
  - @openprim/db@0.5.1
  - @openprim/ledger@0.3.1

## 0.4.2

### Patch Changes

- 0657325: Orders made by `startCheckout`, `stripeCheckout` and `paypalCheckout` keep the name of each product in `title`, so a list of orders can say what was bought. A name of more than 500 characters is cut.
- Updated dependencies [17f64b7]
  - @openprim/commerce-cart@0.3.1

## 0.4.1

### Patch Changes

- 0d623d6: With `onePerCart`, a cart is paid once, also when the first payment is through before the second tab asks. Your tables stay as they are.
  
  - **A request that got a `PaymentUnclearError`** and comes again with the same `idempotencyKey` gets the first order when that one was paid meanwhile, also if the cart is empty by then. Before, it could start a second payment.
  - **A request that waits, is changed and waits again** with the same key gets the paid order, too.
  - **For a minute after a payment,** a new request with the same goods in the same cart gets the paid order. Another tab can have loaded the cart just before. Before, it started a second payment, and a provider that takes the money at once, such as from a saved card, took it twice.
  - **A buyer who wants the same goods again within that minute** gets the paid order, too, and no money is taken. After the minute it is a new purchase.
  - **Do you look into `checkout_request` yourself,** for example to give back what you reserved? A row can now have an empty `order_id`: that request had to wait for the first order and has none of its own. Look at `order_id`, and not only whether there is a row.
  - **How long a payment has been starting** is now counted by the clock of the database alone. A server whose clock was more than a minute ahead ended the order of a payment that was still starting.

## 0.4.0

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
- 527a73d: The checkout reads from the cart whether its prices include tax.
  
  | Before | After |
  | --- | --- |
  | `startCheckout(deps, { cart, priceMode, buyerRef, currency, buyerCountry, idempotencyKey })` | the same without `priceMode`, also in `paypalCheckout(…).start` and `stripeCheckout(…).start` |
  | `cartId` in the same input, which was never read | removed. Load the cart on your server and pass it as `cart` |
  | `submit({ cartId, priceMode, currency, buyerCountry })` of `useCheckout` | `submit({ cartId, currency, buyerCountry })` |
  | `CheckoutStartInput.priceMode` in `client.start(input)` | removed. The route on your server doesn't need it |
  
  A cart with prices of both kinds is refused with `INVALID_INPUT`, as before. A missing `cart` is `INVALID_INPUT` too, and no longer `EMPTY_CART`. A checkout that was started before the update can be repeated with the same `idempotencyKey` and finds its order.
- `createFakeIntentStore` from `@openprim/commerce-checkout/testing` answers a paid charge with what was paid, as every intent store does now.
  
  | Before | After |
  | --- | --- |
  | `store.setClaimResult(chargeKey, 'settled')` | `store.intents.set(chargeKey, { status: 'settled', amount: 5000n, currency: 'EUR' })` |
  | `store.setClaimResult(chargeKey, 'pending')` | `store.intents.set(chargeKey, { status: 'pending', amount: 5000n, currency: 'EUR' })` |
  | `store.setClaimResult(chargeKey, 'won')` | nothing: a charge that isn't in `store.intents` is won |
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
- c6587c9: Paths that only repeated the main one are gone, and so is a tax rule that knew one country.
  
  | Before | After |
  |---|---|
  | `@openprim/commerce-checkout/reconcile` | `@openprim/commerce-checkout` |
  | `@openprim/commerce-fulfillment/digital`, `/voucher`, `/physical` | `@openprim/commerce-fulfillment` |
  | `resolveTaxability({ supplier, customer, supplyType })` from `@openprim/tax/taxability` | gone. It knew only that a seller in Israel charges no VAT to buyers abroad. `@openprim/tax/calculator` works out the tax for an address, with the rates of Stripe or your own |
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
- 6728ee3: Amounts in Icelandic króna (ISK) and Ugandan shillings (UGX) are what they say, also with Stripe. Both have no decimals, but Stripe counts them with two: for 5000 ISK it wants the number 500000. The Stripe calls convert this in both directions, so `5000n` is 5000 ISK everywhere, in your orders and in your ledger, too.
  
  **Do you sell in ISK or UGX with Stripe? Then do this before you update:**
  
  - **If your app multiplies these amounts by 100 for Stripe itself, remove that.** Otherwise your buyers are asked for a hundred times the price.
  - If it doesn't, your buyers paid a hundredth of the price until now: Stripe took 50 ISK for 5000 ISK. Compare your orders in these currencies with the payments in Stripe's dashboard.
  
  | Before | After |
  | --- | --- |
  | `charge({ amount: 500000, currency: 'ISK' })` for 5000 ISK | `charge({ amount: 5000n, currency: 'ISK' })` |
  | the same factor in `applicationFeeAmount`, `refund`, `startHold`, `captureHold`, `startCharge` and `submitPayout` | the plain amount |
  | `event.amount / 100` in a webhook, and with `readCharge` | `event.amount` |
  | `startCheckout` of `@openprim/commerce-checkout` with a total that the provider can never take, such as 5001 in KWD: there is an order, and you get `PaymentFailedError` | there is no order, and you get `InvalidAmountError` from Stripe or `PaypalPayloadError` from PayPal |
  
  **Payments in ISK and UGX that were started before the update:**
  
  - A payment that the buyer finishes after the update is reported with what Stripe really took. If that is a hundredth of the price, the order isn't marked as paid: `readCharge` with the amount of the order throws `ChargeConflictError`, a `settlementPreflight` like the one in the README of `@openprim/commerce-checkout` turns it away and names it in your log, and without one the webhook answers with an error. Ask for the rest, or send the money back.
  - An order that was marked as paid before the update can have paid only a hundredth. Then refund it in Stripe's dashboard, because a refund of the full price is more than Stripe has.
  - A charge, hold or refund that was sent before the update and is sent again after it has another amount. Stripe refuses it with an idempotency error and takes nothing. Use a new key once you know at Stripe that the first one is over.
  - `checkHold`, `captureHold`, `releaseHold`, and `checkCharge` and `charge` of a saved payment method compare your amount with Stripe's. For one that was started before the update, pass what Stripe has: `50n` where you asked for 5000 ISK. Otherwise you get `HoldConflictError` or `SavedConflictError`, which says the amount. To end such a payment with `cancelCharge`, leave `amount` out.
  - Ledger entries stay as they are. Correct the ones that are wrong with an entry of your own.
  
  **BHD, JOD, KWD, OMR and TND** have three decimals, and Stripe takes only amounts whose last digit is 0. Another amount is an `InvalidAmountError` before anything is sent, and before the checkout makes an order. Round your prices, taxes included, to 10 of the smallest unit.
  
  **PayPal** takes HUF and TWD only without decimals, and has no ISK, UGX or KWD. The checkout refuses such a total before it makes an order, too, and such a refund before it saves one. `checkAmount(amount, currency)` of a provider tells you the same for orders that you make yourself.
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
- Updated dependencies [48fe670]
- Updated dependencies [f8b2c99]
- Updated dependencies [85297d9]
- Updated dependencies [9c83f9d]
- Updated dependencies [30b9117]
- Updated dependencies [89294c9]
- Updated dependencies [0ba6d58]
- Updated dependencies [20fa67f]
- Updated dependencies [6da6415]
- Updated dependencies [c6587c9]
- Updated dependencies [3286b35]
- Updated dependencies [9bed67d]
- Updated dependencies [cb58200]
- Updated dependencies [c19650e]
- Updated dependencies [7e1abe8]
- Updated dependencies [a738d00]
- Updated dependencies [6451e34]
- Updated dependencies [c1b2ec1]
- Updated dependencies [d46a863]
- Updated dependencies [6728ee3]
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
  - @openprim/billing@0.6.0
  - @openprim/commerce-orders@0.5.0
  - @openprim/commerce-catalog@0.2.0
  - @openprim/commerce-promotions@0.3.0
  - @openprim/ledger@0.3.0
  - @openprim/commerce-cart@0.3.0
  - @openprim/commerce-fulfillment@0.5.0
  - @openprim/tax@0.3.0

## 0.3.0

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
- 02d5be3: Money that pays for nothing reaches your app, through the new `onProblem`. It gets the payment's ID, amount and currency, so a person can look at it and send it back.
  
  - **Pass `onProblem` to `ingestWebhook` of `@openprim/billing` and to your checkout.** One function fits both. Without it, such a payment is written to `console.error`.
  - `second_payment`: a buyer paid twice for one charge key with Stripe. The second payment has an entry of its own in the ledger, so the ledger is right before and after you send it back. `dispatch` doesn't get it when `onProblem` is set. This needs the new `@openprim/ledger`, and finds payments whose first one was booked with this version.
  - `late_payment`: money came for an order that had failed or was cancelled, and there is no `onLatePayment`. The webhook of `makeSettlementDispatch` answers 200 for both kinds now, once your app has them. It was a 500 until the provider gave up. When `onProblem` throws, the event comes again.
  - Only two payment intents of Stripe are two payments for certain. With other IDs it can be one payment under two names, such as `pi_1` and `ch_1`. Such a payment is not booked again, and `console.error` tells you to look at both.
  
  **`@openprim/billing/subscriptions`: return `paymentId` from `parseWebhook`, the provider's ID for the payment, the same one in every event about it, and `paidAt`.** Each payment is booked by itself then, also when there are several in a month. Payments that are booked under the month are recognised. The event you get back has the payment as `chargeKey` and `providerRef`; find the subscription by `subscriptionId`. Without `paymentId`, one payment per month is booked as before, and another event for that month is written to `console.error`. If you had plans that charge more than once a month, compare your ledger with the provider's list of payments.
  
  In `@openprim/ledger`, `appendEntry` takes `returnExisting`, and says in `existing` what is saved under a key that is taken.
- a4826ef: A cart can't be paid twice any more, when you want that. A buyer who presses "pay" in two tabs, or on two devices, gets two orders and two payments, and the browser can't prevent it.
  
  - **Pass `onePerCart: payments` to the checkout, and run `pushSchema` or your migrations again.** Then `startCheckout` settles the first payment of a cart before it starts a second one. If the buyer paid, or the money is on its way, you get the first order. If nobody paid, the first payment is cancelled at the provider and its order fails. If the provider doesn't answer, you get `PaymentUnclearError` and nothing was started.
  - `payments` is what `stripe(…)` of `@openprim/billing/stripe` returns, or anything with `readCharge` and `cancelCharge`. `cart.id` has to be the ID of the buyer's cart.
  - New `onLatePayment`: money that comes for an order that had failed or was cancelled. Refund it there, or tell a person. Without it, `onProblem` gets the payment.
  - Without `onePerCart`, nothing changes.
- 1074e18: An order ends when its bank debit bounces or its voucher runs out, days after the buyer was done.
  
  **billing**
  
  - A payment that fails at Stripe is an event of the kind `payment_failed`. It says which charge it is, and why it failed. `onItsWay` is true when the buyer was done and the money should have come later. After a refused card it's false, and the buyer can try again.
  - **Does your `dispatch` look for `payment_intent.payment_failed` in events of the kind `other`?** Look for `event.kind === 'payment_failed'` now. `event.raw` is still Stripe's event. A `switch` over all kinds needs a case for it.
  
  **commerce-checkout**
  
  - `makeSettlementDispatch` marks the order `failed` when its payment was on its way. Subscribe your Stripe webhook to `payment_intent.payment_failed` for this.
  - **Do you reserve stock or a voucher for an order?** Give it back in the new `onFail`. It runs once per order, in the transaction that marks it failed.
  - Call `failCheckout` in your timer too, for orders that nobody paid. The README shows where.
  - With a `dispatch` of your own, call `failCheckout`. For an order from `preparePurchase`, call `recordPurchaseOutcome` with a cancelled outcome. The README shows both.
- 47d5455: Take PayPal payments with the new `@openprim/commerce-checkout/paypal`. `paypalCheckout` starts the payment, takes the money when the buyer comes back, answers PayPal's webhook, finishes what stayed open, and sends refunds for users with the permission `orders.manage`. It saves who asked for them. It has a table of its own, `checkout_payment`, which `pushPaymentsSchema` makes, and it books payments and refunds in your ledger. The README shows the wiring.
  
  `@openprim/commerce-checkout/paypal/purchase` records a `/purchase` that's paid with PayPal: as `unknown` until the money is there. When you record it as `pending`, `recordPurchaseOutcome` tells you so.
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
- ff6c83d: Take Stripe payments with the new `@openprim/commerce-checkout/stripe`. `stripeCheckout` has the same calls as `paypalCheckout`: `start`, `finish`, `webhook`, `finishOpen` and `refund`. You bring your database, `stripe({ secretKey, webhookSecret })` and what delivers an order. The stores, the ledger, retries and refunds are done for you. The table is `checkout_payment`, which `pushPaymentsSchema` makes.
  
  With both providers:
  
  - `onSettle` runs once in the transaction that marks an order paid, and `onFail` in the one that marks it failed. Sell what you had reserved, or give it back there.
  - A cart has one open payment, also when a buyer presses "pay" in two tabs. It goes by `cart.id`. **If yours isn't the ID of the buyer's cart, set `onePerCart: false`.** `start` can throw `PaymentUnclearError` now. Send the same request again then. It needs the table `checkout_cart`, so run `pushSchema` again.
  - **A shop with PayPal and Stripe makes both checkouts with the same `db`.** The buyer can change between them then.
  
  The checkout you wire yourself, with `startCheckout` and `makeSettlementDispatch`, stays as it is.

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
- Updated dependencies [79e8fef]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [02d5be3]
- Updated dependencies [942021e]
- Updated dependencies [64b5a99]
- Updated dependencies [1074e18]
- Updated dependencies [8fb9ccd]
- Updated dependencies [e06f56a]
- Updated dependencies [37b7830]
- Updated dependencies [e06f56a]
- Updated dependencies [942021e]
- Updated dependencies [67bf27f]
- Updated dependencies [767e478]
- Updated dependencies [2866930]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/billing@0.5.0
  - @openprim/commerce-cart@0.2.0
  - @openprim/commerce-catalog@0.1.6
  - @openprim/commerce-orders@0.4.0
  - @openprim/commerce-fulfillment@0.4.0
  - @openprim/tax@0.2.1

## 0.2.4

### Patch Changes

- Updated dependencies [a20f776]
- Updated dependencies [bc88422]
- Updated dependencies [2d4db51]
  - @openprim/billing@0.4.0
  - @openprim/commerce-fulfillment@0.3.0
  - @openprim/commerce-orders@0.3.1

## 0.2.3

### Patch Changes

- Updated dependencies [122580c]
- Updated dependencies [a405a2e]
- Updated dependencies [fe3045e]
  - @openprim/commerce-fulfillment@0.2.0
  - @openprim/commerce-orders@0.3.0
  - @openprim/db@0.3.3

## 0.2.2

### Patch Changes

- afd3b5e: Compare the currency of a payment with the currency of the order before it's marked paid, next to the amount. `settleCheckout` accepts the currency as its last argument.
- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [858f6e4]
- Updated dependencies [afd3b5e]
- Updated dependencies [1ef2100]
- Updated dependencies [14d2d0d]
- Updated dependencies [afd3b5e]
  - @openprim/billing@0.3.0
  - @openprim/commerce-cart@0.1.5
  - @openprim/commerce-catalog@0.1.5
  - @openprim/commerce-fulfillment@0.1.6
  - @openprim/commerce-orders@0.2.2
  - @openprim/tax@0.2.0

## 0.2.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
- Updated dependencies [c8558d1]
  - @openprim/billing@0.2.1
  - @openprim/commerce-cart@0.1.4
  - @openprim/commerce-catalog@0.1.4
  - @openprim/commerce-fulfillment@0.1.5
  - @openprim/commerce-orders@0.2.1
  - @openprim/db@0.3.2
  - @openprim/tax@0.1.4

## 0.2.0

### Minor Changes

- - `onSettle` runs once per order, however often the settlement arrives.
  - A settlement that arrives after a refund delivers only lines without a refund. A line that was refunded in part, or whose refund is pending, is reported with `FulfillmentIncompleteError`. If the buyer still gets some of it, call `fulfillOrder` with only that line and the quantity that is owed.
  - A payment is accepted when the provider reports its time in whole seconds.
  - The webhook store for tests uses a `claim_token` column.

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @openprim/billing@0.2.0
  - @openprim/commerce-fulfillment@0.1.4
  - @openprim/commerce-orders@0.2.0

## 0.1.3

### Patch Changes

- 4c833f6: `createPgDedupStore` from `@openprim/commerce-checkout/testing` takes any pool with a `query` method, such as a `pg` Pool.
- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/billing@0.1.3
  - @openprim/commerce-cart@0.1.3
  - @openprim/commerce-catalog@0.1.3
  - @openprim/commerce-fulfillment@0.1.3
  - @openprim/commerce-orders@0.1.3
  - @openprim/tax@0.1.3

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8567d13]
  - @openprim/db@0.3.0
  - @openprim/billing@0.1.2
  - @openprim/commerce-catalog@0.1.2
  - @openprim/commerce-cart@0.1.2
  - @openprim/commerce-fulfillment@0.1.2
  - @openprim/commerce-orders@0.1.2
  - @openprim/tax@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0
  - @openprim/billing@0.1.1
  - @openprim/commerce-fulfillment@0.1.1
  - @openprim/commerce-cart@0.1.1
  - @openprim/commerce-catalog@0.1.1
  - @openprim/commerce-orders@0.1.1
  - @openprim/tax@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `billing` (0.6.2)
  - `commerce-cart` (0.1.2)
  - `commerce-catalog` (0.3.2)
  - `commerce-fulfillment` (0.1.4)
  - `commerce-orders` (0.3.5)
  - `tax` (0.2.3)

### 0.2.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `billing` (0.6.1)
  - `commerce-cart` (0.1.1)
  - `commerce-catalog` (0.3.1)
  - `commerce-fulfillment` (0.1.3)
  - `commerce-orders` (0.3.4)
  - `tax` (0.2.2)

### 0.2.0

#### Minor Changes

- a8ba023: Expose read-only buyer-scoped recovery by the original preparation operation, preserving native purchase verification and all monetary state.

#### Patch Changes

- Updated dependencies [7caf0a0]
- Updated dependencies [be0fc6b]
- Updated dependencies [a4dc9df]
- Updated dependencies [b82bab3]
- Updated dependencies [ac9a443]
- Updated dependencies [4dc87dd]
  - `commerce-catalog` (0.3.0)
  - `billing` (0.6.0)
  - `commerce-cart` (0.1.0)
  - `commerce-fulfillment` (0.1.2)
  - `db` (0.6.1)
  - `commerce-orders` (0.3.2)

### 0.1.1

#### Patch Changes

- Updated dependencies [04866bc]
- Updated dependencies [6193146]
  - `db` (0.6.0)
  - `billing` (0.5.0)
  - `commerce-cart` (0.0.4)
  - `commerce-catalog` (0.2.1)
  - `commerce-fulfillment` (0.1.1)
  - `commerce-orders` (0.3.1)
  - `tax` (0.2.1)

### 0.1.0

#### Minor Changes

- 5cfc433: Compose server-authoritative physical purchases with original stock, promotion, funding, referral and durable outcome records.
- a917cb1: Add owner-scoped seller configuration and immutable settlement terms, with preserved original policy and per-seller payment/refund/confirmation source facts.

#### Patch Changes

- 5f09180: Add immutable order funding and component-capped split-tender refunds, and isolate managed orders from legacy recovery paths.
- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [cee623c]
- Updated dependencies [684b8b9]
  - `commerce-orders` (0.3.0)
  - `tax` (0.2.0)
  - `commerce-fulfillment` (0.1.0)
  - `billing` (0.4.2)

### 0.0.11

#### Patch Changes

- 889bb72: Preserve the original checkout identity and payment state across retries after catalog changes, with explicit conflict and legacy-recovery handling.
- d5e833c: Add a transaction-checked variant lifecycle with stable SKU identities, exact prices and archival. Public reads and new checkout attempts exclude archived variants while committed payment recovery remains stable. Price replacement now requires an active database transaction; variant wire data carries an explicit status.
- Updated dependencies [889bb72]
- Updated dependencies [d5e833c]
  - `commerce-orders` (0.2.0)
  - `commerce-catalog` (0.2.0)
  - `commerce-fulfillment` (0.0.7)

### 0.0.10

#### Patch Changes

- Updated dependencies [2e832cc]
  - `billing` (0.4.0)
  - `commerce-orders` (0.1.8)

### 0.0.9

#### Patch Changes

- Updated dependencies [af6da2b]
  - `billing` (0.3.0)
  - `commerce-orders` (0.1.7)

### 0.0.8

#### Patch Changes

- Updated dependencies [34cfeef]
  - `billing` (0.2.0)
  - `commerce-orders` (0.1.6)

### 0.0.7

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `billing` (0.1.3)
  - `commerce-cart` (0.0.3)
  - `commerce-catalog` (0.1.3)
  - `commerce-fulfillment` (0.0.6)
  - `commerce-orders` (0.1.5)
  - `tax` (0.1.3)

### 0.0.6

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
  - `billing` (0.1.2)
  - `commerce-cart` (0.0.2)
  - `commerce-fulfillment` (0.0.5)
  - `commerce-orders` (0.1.4)
  - `commerce-catalog` (0.1.2)
  - `tax` (0.1.2)

### 0.0.5

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `billing` (0.1.1)
  - `commerce-cart` (0.0.1)
  - `commerce-catalog` (0.1.1)
  - `commerce-fulfillment` (0.0.4)
  - `commerce-orders` (0.1.3)
  - `tax` (0.1.1)

### 0.0.4

#### Patch Changes

- Updated dependencies [560a46a]
  - `billing` (0.1.0)
  - `commerce-orders` (0.1.2)

### 0.0.3

#### Patch Changes

- Updated dependencies [b4ea296]
- Updated dependencies [2626769]
- Updated dependencies [a20f6f7]
  - `billing` (1.0.0)
  - `tax` (0.1.0)
  - `commerce-orders` (0.1.1)

### 0.0.2

#### Patch Changes

- 34bcf42: Add INVALID_QTY error variant — validateCheckout now rejects non-integer or zero qty cart lines.
- Updated dependencies [20802ce]
  - `commerce-fulfillment` (0.0.3)

### 0.0.1

#### Patch Changes

- Updated dependencies [0b1a962]
- Updated dependencies [a9f2873]
  - `commerce-catalog` (0.1.0)
  - `commerce-orders` (0.1.0)
  - `commerce-fulfillment` (0.0.2)
