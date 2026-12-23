---
"@openprim/commerce-inventory": minor
---

`putBack` puts returned goods back on sale. It only runs when your app calls it, because a returned item may be broken. Tell it the hold or the order line the item was sold from, and it refuses to put back more than was sold there. A retry with the same key counts once.

**There is a new table, `stock_return`, so run `pushSchema` before you call it.** With Drizzle Kit, add `stockReturn` to your schema file if you list the tables one by one, then run `drizzle-kit generate` and `drizzle-kit migrate`.
