---
"@openprim/billing": minor
---

A PayPal refund says which charge it is for, and PayPal has to agree. PayPal keeps the `chargeKey` with every payment that `charge`, a hold or a saved payment method of this package made.

| Before | After |
| --- | --- |
| `paypal.refund({ refundKey, chargeKey, refundId: captureId, amount, currency })` | `paypal.refund({ refundKey, chargeKey, refundId, providerChargeId: captureId, amount, currency })`. Without `providerChargeId` it is an `InvalidRequestError` |
| `paypal.refund` for a payment that PayPal has no charge key for | add `madeElsewhere: true` |
| `paypal.refund` for a payment that has other names at PayPal, such as one from another system | pass the capture's ID as `chargeKey`, too: `{ chargeKey: captureId, providerChargeId: captureId, … }` |

- **Nothing changes** for `paypalCheckout`, and for `executeRefund` with `(request) => paypal.refund({ ...request, providerChargeId: request.chargeKey })`: both name the payment itself.
- A refund that is refused this way sends nothing. `error.context.field` says what is missing.
- New type `PaypalRefundRequest` in `@openprim/billing/paypal`.
