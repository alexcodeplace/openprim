---
"@openprim/commerce-checkout": minor
---

Take PayPal payments with the new `@openprim/commerce-checkout/paypal`. `paypalCheckout` starts the payment, takes the money when the buyer comes back, answers PayPal's webhook, finishes what stayed open, and sends refunds for users with the permission `orders.manage`. It saves who asked for them. It has a table of its own, `checkout_payment`, which `pushPaymentsSchema` makes, and it books payments and refunds in your ledger. The README shows the wiring.

`@openprim/commerce-checkout/paypal/purchase` records a `/purchase` that's paid with PayPal: as `unknown` until the money is there. When you record it as `pending`, `recordPurchaseOutcome` tells you so.
