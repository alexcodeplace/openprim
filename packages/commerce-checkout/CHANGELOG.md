# @openprim/commerce-checkout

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
