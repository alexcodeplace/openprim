---
"@openprim/commerce-orders": minor
---

`createOrder` works out what it only checked before. Leave out `subtotal`, `tax`, `discount`, `splits`, and the `lineTotal` and `currency` of each line. The sums have to add up to `total`, as before. `splits` is still needed when a line has a `vendorId`.

- A line can have `lineTotal` without `unitPrice`, for a price that the pieces don't divide.
- With `paid: { chargeRef }` an order starts as `paid`, for money that is there already. A payment can pay for one order only.

Calls that give all fields work as before, and find the orders they made earlier.
