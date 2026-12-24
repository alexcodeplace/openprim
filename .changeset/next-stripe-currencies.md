---
"@openprim/billing": minor
"@openprim/commerce-checkout": minor
---

Amounts in Icelandic króna (ISK) and Ugandan shillings (UGX) are what they say, also with Stripe. Both have no decimals, but Stripe counts them with two: for 5000 ISK it wants the number 500000. The Stripe calls convert this in both directions, so `5000n` is 5000 ISK everywhere, in your orders and in your ledger, too.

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
