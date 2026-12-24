---
"@openprim/commerce-cart": patch
---

The lines of a cart come in the order in which they were added, every time. So a cart that is loaded again is the same request for `startCheckout` with the same `idempotencyKey`. The tables stay as they are: the ID of a new line begins with the time. Lines that are in a cart already have a fixed order, too, but not the one in which they were added.
