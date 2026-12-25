# @openprim/commerce-checkout-react

## 0.4.1

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/billing-react@0.2.3
  - @openprim/commerce-checkout@0.5.3

## 0.4.0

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
  - @openprim/commerce-checkout@0.5.0

## 0.3.1

### Patch Changes

- ec073d0: When another tab is paying for the same cart, `submit` always shows the phase `settling`, also after `cart_changed` and `stale`. Before, the page showed nothing then.
- d556d55: The README of each of these packages begins with an install line that has everything its first example needs. The first examples of `commerce-catalog`, `commerce-checkout-react` and `commerce-inventory` are new, and the others import all that they use.
- Updated dependencies [ec073d0]
- Updated dependencies [d556d55]
- Updated dependencies [9680577]
  - @openprim/commerce-checkout@0.4.3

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
- 527a73d: The checkout reads from the cart whether its prices include tax.
  
  | Before | After |
  | --- | --- |
  | `startCheckout(deps, { cart, priceMode, buyerRef, currency, buyerCountry, idempotencyKey })` | the same without `priceMode`, also in `paypalCheckout(…).start` and `stripeCheckout(…).start` |
  | `cartId` in the same input, which was never read | removed. Load the cart on your server and pass it as `cart` |
  | `submit({ cartId, priceMode, currency, buyerCountry })` of `useCheckout` | `submit({ cartId, currency, buyerCountry })` |
  | `CheckoutStartInput.priceMode` in `client.start(input)` | removed. The route on your server doesn't need it |
  
  A cart with prices of both kinds is refused with `INVALID_INPUT`, as before. A missing `cart` is `INVALID_INPUT` too, and no longer `EMPTY_CART`. A checkout that was started before the update can be repeated with the same `idempotencyKey` and finds its order.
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

- Updated dependencies [6728ee3]
- Updated dependencies [f8b2c99]
- Updated dependencies [527a73d]
- Updated dependencies [4d1fbec]
- Updated dependencies
- Updated dependencies [9c83f9d]
- Updated dependencies [c6587c9]
- Updated dependencies [cb58200]
- Updated dependencies [c19650e]
- Updated dependencies [6451e34]
- Updated dependencies [6728ee3]
- Updated dependencies [b3a30c8]
- Updated dependencies [ad80ac7]
- Updated dependencies [468f53e]
- Updated dependencies [8c5ba5a]
  - @openprim/commerce-checkout@0.4.0
  - @openprim/commerce-orders-react@0.3.0
  - @openprim/billing-react@0.2.1

## 0.2.0

### Minor Changes

- 85901f6: A payment that takes longer no longer leaves the button on "confirming", and the payment form no longer comes back after the buyer paid. Update both packages together.
  
  **`reset()` does nothing while a payment is on its way.** A buyer who starts over could pay for both orders. `submit()` asks your server about the first order then, also when the cart changed. This lasts until your server says that the order is paid, failed or cancelled. If you know that the payment failed and your server doesn't, for example a bank debit, call the new `resetFailedPayment()`. The README says how your server marks such an order.
  
  - `confirm` returns `{ kind: 'processing' }` and `status` becomes `processing` when the buyer is done but the money isn't there yet: a bank debit, a voucher, or money that you only reserved. This was `requires_redirect`, although the browser stayed on the page. If your code lists every result or every `status`, add this one, and tell the buyer that the payment is on its way.
  - When the buyer closes a QR code without paying, `confirm` returns an error with the code `payment_not_finished`, and the form still works. The code can still be paid, so the checkout keeps the order until Stripe says that nobody paid.
  - The checkout goes to `settling` after the payment and asks your server how it went. It stays there while the server waits for the payment webhook. Before, the payment form came back in that time, also after a normal card payment.
  - When a buyer comes back from their bank's page, `StripePaymentProvider` asks Stripe how the payment went, also after the Back button. The form stays away if they paid.
  - When the connection drops while the buyer pays, `confirm` asks Stripe, too. Without an answer, the error has the code `payment_unknown`. The checkout keeps the order until Stripe or your server knows more: `reset()` and a changed cart don't start a new one. An answer from Stripe or your server that takes longer than 15 seconds counts as no answer.
  - A payment on its way counts in every tab of the browser. The checkout remembers it in `localStorage` under `checkout-paying:<cartId>`, so give every cart an ID of its own.
  - When the cart changed before a reload, the checkout says `cart_changed`. It showed the form for the old cart.
  - When the buyer pays again for a payment that went through already, `confirm` returns `succeeded` or `processing`. That was an error.
  - After a refused card, the buyer can try again in the same form. Pay did nothing before, until `submit()`.
  - An order that was paid but can't be delivered has the new `phase` `unfulfillable`. It was `failed`, as if nobody had paid. If your code lists every `phase`, add it. `refunded` and `partially_refunded` orders are `paid`; the checkout kept asking before.
  - After your server says that an order failed, `submit()` starts a new one. It kept failing before, until `reset()`.
  - `StripePaymentProvider` refuses the client secret of a SetupIntent (`seti_…`) with a clear error. It accepted one before, but `confirm` can only take payments, so the card was never saved. Use Stripe's own form for that.

### Patch Changes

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
- Updated dependencies [2458cf4]
- Updated dependencies [79e8fef]
- Updated dependencies [02d5be3]
- Updated dependencies [4a081aa]
- Updated dependencies [a4826ef]
- Updated dependencies [1074e18]
- Updated dependencies [85901f6]
- Updated dependencies [47d5455]
- Updated dependencies [37b7830]
- Updated dependencies [942021e]
- Updated dependencies [67bf27f]
- Updated dependencies [ff6c83d]
  - @openprim/util@0.5.0
  - @openprim/commerce-checkout@0.3.0
  - @openprim/billing-react@0.2.0
  - @openprim/commerce-orders-react@0.2.1

## 0.1.7

### Patch Changes

- Updated dependencies [a405a2e]
  - @openprim/commerce-orders-react@0.2.0
  - @openprim/commerce-checkout@0.2.3

## 0.1.6

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [afd3b5e]
- Updated dependencies [3dd68e8]
  - @openprim/commerce-checkout@0.2.2
  - @openprim/billing-react@0.1.4
  - @openprim/commerce-orders-react@0.1.4

## 0.1.5

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/billing-react@0.1.3
  - @openprim/commerce-checkout@0.2.1
  - @openprim/commerce-orders-react@0.1.3
  - @openprim/util@0.4.2

## 0.1.4

### Patch Changes

- Updated dependencies
  - @openprim/commerce-checkout@0.2.0
  - @openprim/billing-react@0.1.2
  - @openprim/commerce-orders-react@0.1.2

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [e099997]
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0
  - @openprim/commerce-checkout@0.1.3
  - @openprim/billing-react@0.1.1
  - @openprim/commerce-orders-react@0.1.1

## 0.1.2

### Patch Changes

- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/util@0.3.0
  - @openprim/commerce-checkout@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0
  - @openprim/commerce-checkout@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.0

#### Minor Changes

- d265c67: Share the existing bounded relative URL boundary and support safe same-origin payment continuations without allowing absolute HTTP redirects.

#### Patch Changes

- Updated dependencies [a8ba023]
- Updated dependencies [d265c67]
- Updated dependencies [97205fb]
  - `commerce-checkout` (0.2.0)
  - `util` (0.6.0)
  - `billing-react` (0.0.8)

### 0.1.1

#### Patch Changes

- `commerce-checkout` (0.1.1)
  - `billing-react` (0.0.7)

### 0.1.0

#### Minor Changes

- 684b8b9: Add headless complete-purchase bindings with validated server state, original-operation retries and account-isolated read recovery.

#### Patch Changes

- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [684b8b9]
- Updated dependencies [a917cb1]
  - `commerce-checkout` (0.1.0)
  - `commerce-orders-react` (0.1.0)

### 0.0.11

#### Patch Changes

- Updated dependencies [889bb72]
- Updated dependencies [d5e833c]
  - `commerce-checkout` (0.0.11)

### 0.0.10

#### Patch Changes

- `billing-react` (0.0.6)
  - `commerce-checkout` (0.0.10)

### 0.0.9

#### Patch Changes

- `billing-react` (0.0.5)
  - `commerce-checkout` (0.0.9)

### 0.0.8

#### Patch Changes

- `billing-react` (0.0.4)
  - `commerce-checkout` (0.0.8)

### 0.0.7

#### Patch Changes

- `commerce-checkout` (0.0.7)

### 0.0.6

#### Patch Changes

- 801cad3: Modernize package-facing compatibility for the Node 26 toolchain. Better Auth 1.7 requires the exported account schema to add `issuer`, enforce `(issuer, accountId)` uniqueness, and add JWKS metadata columns (`expiresAt`, `alg`, `crv`); existing Better Auth engine databases must apply the corresponding schema migration. React-facing packages now use React 19 element types, locale persistence remains usable when browser storage is unavailable, and the rich-text editor uses the Tiptap 3 editor and `setContent` APIs.
- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
- Updated dependencies [801cad3]
  - `commerce-checkout` (0.0.6)
  - `billing-react` (0.0.3)

### 0.0.5

#### Patch Changes

- `commerce-checkout` (0.0.5)

### 0.0.4

#### Patch Changes

- `billing-react` (0.0.2)
- `commerce-checkout` (0.0.4)

### 0.0.3

#### Patch Changes

- `billing-react` (0.0.1)
- `commerce-checkout` (0.0.3)

### 0.0.2

#### Patch Changes

- Updated dependencies [34bcf42]
  - `commerce-checkout` (0.0.2)

### 0.0.1

#### Patch Changes

- `commerce-checkout` (0.0.1)
