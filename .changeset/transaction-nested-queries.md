---
"@openprim/db": patch
---

A query that contains another query works inside a transaction. Before, it failed with `Cannot read properties of null (reading 'constructor')`, for every subquery, `exists`, `inArray` with a query, `with`, `unionAll` and the other set operations, and `$count` inside a select. Outside a transaction the same queries worked. A query kept after its transaction ended is still refused.
