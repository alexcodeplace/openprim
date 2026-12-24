---
"@openprim/auth": minor
---

`@openprim/auth/oauth-provider` runs on Cloudflare D1, too. Pass the client of `d1` to the same functions. `pushSchema(db)` creates the tables, and `oauthProviderD1Sql()` gives the statements for a migration file.

With `createCustomAuth` on D1, `revokeTokensForSubject(db, userId)` now works in `endTokens`.
