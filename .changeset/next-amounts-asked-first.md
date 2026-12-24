---
"@openprim/commerce-marketplace": minor
"@openprim/commerce-orders": minor
---

Some amounts a payment provider can never take, such as 5.001 KWD at Stripe. A purchase from several sellers and `executeRefund` ask the provider now before anything is saved. For this they need your provider:

| Before | After |
| --- | --- |
| `preparePurchase` makes the order, and the charge fails | with `payments: [payments]` in the `PurchaseComposition` there is no order, and you get `PURCHASE_UNAVAILABLE` with `field: 'externalMinor'` |
| `executeRefund(db, user, orderId, lines, payments.refund, { operationId })` saves the refund, and it stays open | with `{ operationId, lookup: payments }` no refund is saved, and you get the error of the provider |

`requestOrderRefund` doesn't know your provider. Call `payments.checkAmount?.(amount, currency)` before it.
