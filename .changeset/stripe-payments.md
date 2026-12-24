---
"@openprim/billing": minor
---

Read, cancel and pay back a Stripe payment without a Stripe client of your own.

- `stripe(…)` has `readCharge` and `cancelCharge`. Both say how the payment is, with the same kinds as PayPal's `captureOrder`. Close an order only when `cancelCharge` says `cancelled`, because the buyer can be faster.
- `refund` takes `{ refundKey, providerChargeId, amount, currency }` when you leave out `resolvePaymentIntentId`. It finds a refund it sent before under the same key, also after Stripe has forgotten it, and takes a seller's share back when the payment gave them one. With `resolvePaymentIntentId` nothing changes.
- The options of `stripe` have types now. An option with a wrong name still compiles, but the result has only the calls that every provider has.
