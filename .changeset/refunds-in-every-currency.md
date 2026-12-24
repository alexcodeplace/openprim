---
"@openprim/billing": patch
"@openprim/ledger": patch
---

Refunds in currencies without decimals. **Update both packages together.** `ledger` is an optional peer of `billing` now, so your package manager tells you when yours is too old. It doesn't install it for you.

- **ISK and UGX with Stripe.** When Stripe reports a refund again that version 0.5.0 or earlier had booked, it is found, and not booked a second time. Those versions booked a hundred times the amount, as Stripe counts these two. The old entry stays as it is, so correct it with one of your own if you have not done that yet.
- **`paypal.refundSale`** refunds a payment of a subscription in every currency that a subscription can have, such as JPY, HUF, TWD and CHF. Before, it knew six of them.

In `@openprim/ledger`, `sameAs` of `appendEntry` takes `otherDeltas`: other amounts that the entry may be saved with.
