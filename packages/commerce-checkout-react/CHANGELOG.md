# @openprim/commerce-checkout-react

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
