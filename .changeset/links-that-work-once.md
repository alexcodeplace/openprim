---
"@openprim/auth": minor
---

`dbLinks(db)` from `@openprim/auth/links` makes links that work once, for an invite, a new password or a confirmed address:

- `issue` gives you the secret for the address in your email, and a newer link ends the one before. `use` says whose link it was, once. `works` checks a link without using it up, and `end` ends all links of a user.
- The table `auth_links` keeps a hash and not the secret. Create it with `pushSchema(db)`, or export `authLinks` from your schema file for Drizzle Kit.
- It runs on Postgres and on D1. The email and the page stay yours.
