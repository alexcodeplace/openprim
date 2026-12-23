---
"@openprim/commerce-checkout": minor
---

Take Stripe payments with the new `@openprim/commerce-checkout/stripe`. `stripeCheckout` has the same calls as `paypalCheckout`: `start`, `finish`, `webhook`, `finishOpen` and `refund`. You bring your database, `stripe({ secretKey, webhookSecret })` and what delivers an order. The stores, the ledger, retries and refunds are done for you. The table is `checkout_payment`, which `pushPaymentsSchema` makes.

With both providers:

- `onSettle` runs once in the transaction that marks an order paid, and `onFail` in the one that marks it failed. Sell what you had reserved, or give it back there.
- A cart has one open payment, also when a buyer presses "pay" in two tabs. It goes by `cart.id`. **If yours isn't the ID of the buyer's cart, set `onePerCart: false`.** `start` can throw `PaymentUnclearError` now. Send the same request again then. It needs the table `checkout_cart`, so run `pushSchema` again.
- **A shop with PayPal and Stripe makes both checkouts with the same `db`.** The buyer can change between them then.

The checkout you wire yourself, with `startCheckout` and `makeSettlementDispatch`, stays as it is.
