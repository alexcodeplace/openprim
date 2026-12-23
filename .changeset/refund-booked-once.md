---
"@openprim/billing": patch
"@openprim/commerce-orders": patch
"@openprim/ledger": patch
---

A Stripe refund is booked once in your ledger, also when your app books it after `executeRefund` and from the webhook. Until now it could be booked twice then, because the two used different keys. The refund itself went out once.

**Update all three packages together.** `confirmRefund` recognises refunds that earlier versions booked, under either key, so an old webhook that arrives again or a repeated `executeRefund` adds nothing. Refunds that are open while you update are fine, too. Stop the old version before the new one books refunds: as long as the old one runs, it can still book one twice.

**If you did both, look for entries that are already wrong.** The README of `@openprim/commerce-orders` has [a query that finds them](https://github.com/openprim/openprim/tree/main/packages/commerce-orders#find-refunds-that-were-booked-twice) and shows how to correct them.

- Pass the whole result or event to `confirmRefund`, not some of its fields. The new fields `providerChargeId` and `requestKey` help to find an earlier entry without reading the whole ledger.
- For purchases, a refund that `recordPurchaseRefundOutcome` or `recordOrderRefundOutcome` books and the webhook books too also counts once.
- `billing/stripe` reads the payment before it sends a refund, which is one more request. If your API key may not read payments, refunds work as before.
- If you write your own `ledger` for billing, support the new `sameAs` of `appendEntry`. It holds the other keys of an entry.
