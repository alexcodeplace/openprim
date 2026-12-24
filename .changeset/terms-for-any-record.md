---
"@openprim/taxonomy": minor
---

New package: categories, tags and other terms for any kind of record, such as posts, products or customers, on Postgres and Cloudflare D1. Terms can be below each other, and you can move, merge and count them. `setTerms` gives a record its terms, and `termsOf` reads them. `@openprim/taxonomy/sql` has the parts for your own queries and writes, and `@openprim/taxonomy/migrate` puts the terms of a file into a database.
