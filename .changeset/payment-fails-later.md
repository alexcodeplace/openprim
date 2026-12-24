---
"@openprim/billing": minor
"@openprim/commerce-checkout": minor
---

An order ends when its bank debit bounces or its voucher runs out, days after the buyer was done.

**billing**

- A payment that fails at Stripe is an event of the kind `payment_failed`. It says which charge it is, and why it failed. `onItsWay` is true when the buyer was done and the money should have come later. After a refused card it's false, and the buyer can try again.
- **Does your `dispatch` look for `payment_intent.payment_failed` in events of the kind `other`?** Look for `event.kind === 'payment_failed'` now. `event.raw` is still Stripe's event. A `switch` over all kinds needs a case for it.

**commerce-checkout**

- `makeSettlementDispatch` marks the order `failed` when its payment was on its way. Subscribe your Stripe webhook to `payment_intent.payment_failed` for this.
- **Do you reserve stock or a voucher for an order?** Give it back in the new `onFail`. It runs once per order, in the transaction that marks it failed.
- Call `failCheckout` in your timer too, for orders that nobody paid. The README shows where.
- With a `dispatch` of your own, call `failCheckout`. For an order from `preparePurchase`, call `recordPurchaseOutcome` with a cancelled outcome. The README shows both.
