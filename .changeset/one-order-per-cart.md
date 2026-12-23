---
"@openprim/commerce-checkout": minor
---

A cart can't be paid twice any more, when you want that. A buyer who presses "pay" in two tabs, or on two devices, gets two orders and two payments, and the browser can't prevent it.

- **Pass `onePerCart: payments` to the checkout, and run `pushSchema` or your migrations again.** Then `startCheckout` settles the first payment of a cart before it starts a second one. If the buyer paid, or the money is on its way, you get the first order. If nobody paid, the first payment is cancelled at the provider and its order fails. If the provider doesn't answer, you get `PaymentUnclearError` and nothing was started.
- `payments` is what `stripe(…)` of `@openprim/billing/stripe` returns, or anything with `readCharge` and `cancelCharge`. `cart.id` has to be the ID of the buyer's cart.
- New `onLatePayment`: money that comes for an order that had failed or was cancelled. Refund it there, or tell a person. **Set it, also without `onePerCart`.** Without it, the payment is only written to `console.error`, and the webhook answers 500 until Stripe stops trying.
- Without `onePerCart`, nothing changes.
