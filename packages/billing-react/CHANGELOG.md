# @openprim/billing-react

## 0.2.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/billing@0.7.2

## 0.2.2

### Patch Changes

- Updated dependencies [6c5cf7a]
  - @openprim/billing@0.7.0

## 0.2.1

### Patch Changes

- Updated dependencies [6728ee3]
- Updated dependencies [48fe670]
- Updated dependencies [9c83f9d]
- Updated dependencies [20fa67f]
- Updated dependencies [3286b35]
- Updated dependencies [7e1abe8]
- Updated dependencies [a738d00]
- Updated dependencies [c1b2ec1]
- Updated dependencies [d46a863]
- Updated dependencies [6728ee3]
- Updated dependencies [ed8b69f]
- Updated dependencies [8d5772a]
- Updated dependencies [468f53e]
- Updated dependencies [8c5ba5a]
  - @openprim/billing@0.6.0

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

- Updated dependencies [e79eab1]
- Updated dependencies [02d5be3]
- Updated dependencies [64b5a99]
- Updated dependencies [1074e18]
- Updated dependencies [8fb9ccd]
- Updated dependencies [e06f56a]
- Updated dependencies [37b7830]
- Updated dependencies [767e478]
- Updated dependencies [2866930]
  - @openprim/billing@0.5.0

## 0.1.5

### Patch Changes

- Updated dependencies [a20f776]
- Updated dependencies [2d4db51]
  - @openprim/billing@0.4.0

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [afd3b5e]
- Updated dependencies [afd3b5e]
  - @openprim/billing@0.3.0

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/billing@0.2.1

## 0.1.2

### Patch Changes

- Updated dependencies
  - @openprim/billing@0.2.0

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
  - @openprim/billing@0.1.3

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.8

#### Patch Changes

- 97205fb: Keep provider initialization and confirmation promise failures visible, redacted and owned without changing native payment intent or successful result behavior.
- Updated dependencies [be0fc6b]
- Updated dependencies [ac9a443]
- Updated dependencies [4dc87dd]
  - `billing` (0.6.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [6193146]
  - `billing` (0.5.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [2e832cc]
  - `billing` (0.4.0)

### 0.0.5

#### Patch Changes

- Updated dependencies [af6da2b]
  - `billing` (0.3.0)

### 0.0.4

#### Patch Changes

- Updated dependencies [34cfeef]
  - `billing` (0.2.0)

### 0.0.3

#### Patch Changes

- 801cad3: Modernize package-facing compatibility for the Node 26 toolchain. Better Auth 1.7 requires the exported account schema to add `issuer`, enforce `(issuer, accountId)` uniqueness, and add JWKS metadata columns (`expiresAt`, `alg`, `crv`); existing Better Auth engine databases must apply the corresponding schema migration. React-facing packages now use React 19 element types, locale persistence remains usable when browser storage is unavailable, and the rich-text editor uses the Tiptap 3 editor and `setContent` APIs.
- Updated dependencies [1fd8651]
  - `billing` (0.1.2)

### 0.0.2

#### Patch Changes

- Updated dependencies [560a46a]
  - `billing` (0.1.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [b4ea296]
- Updated dependencies [2626769]
  - `billing` (1.0.0)
