---
"@openprim/billing": minor
"@openprim/commerce-orders": minor
"@openprim/commerce-marketplace": minor
---

A bank can send a refund back weeks after it succeeded. A purchase from several sellers takes that now, too: the refund is `failed`, its items can be refunded again, and the ledger adds up to zero.

| Before | After |
| --- | --- |
| `recordPurchaseRefundOutcome` of `@openprim/commerce-marketplace/purchase` and `recordOrderRefundOutcome` of `@openprim/commerce-orders/finance` refuse a `definite_failure` for a refund that is `executed` | they take it with the provider's ID of that refund: `{ kind: 'definite_failure', provider: 'stripe', code: 'SENT_BACK', providerRef: event.providerRef }`. Without the ID, or with another one, it is refused as before |
| a `refunded` outcome for a refund that failed is refused | the same, but when it has the ID of the refund that failed, it changes nothing and returns that refund |
| `confirmRefundFailed(refundKey, refund, { ledger })` books the money back once for each `refundKey` | once for each refund, also when your webhook and your purchase book it under different keys. Pass the whole event |
| `reconcileMarketplaceEarnings` and `reconcilePurchasePrograms` refuse an order with less refunded than before | what was taken back from sellers and partners stays taken back until the buyer got the money. The new refund takes nothing a second time |

**What you have to do:** handle `refund_failed` in your webhook. The README of `@openprim/commerce-marketplace` has the lines. No table changes.

When a part of the purchase was paid with credit, the outcome is refused with `ORDER_FINANCE_CONFLICT`, and the refund stays `executed`. Pay the buyer the part in money.
