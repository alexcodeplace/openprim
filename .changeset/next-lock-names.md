---
"@openprim/commerce-cart": minor
"@openprim/commerce-marketplace": minor
"@openprim/commerce-orders": minor
"@openprim/ledger": minor
---

The locks in your database begin with the name of their package, such as `@openprim/commerce-cart:cart …`, so none of them can meet one of yours.

**Stop the servers of the earlier version before you start this one.** They lock by the older names, so the two don't wait for each other. While both run, a change to a cart can get lost when another one comes at the same moment, one payment can get two orders from `createOrder` with `paid`, and a ledger entry with `sameAs` can be booked twice.
