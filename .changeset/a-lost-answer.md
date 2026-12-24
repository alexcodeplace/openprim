---
"@openprim/auth": minor
---

Nobody is signed out because the answer of a renewal got lost, for example when somebody leaves a page while it loads. The browser renews again with the cookie it has, however long that takes and however often it happens.

**The table `user_sessions` gets a column.** Add it before you start the new version, which reads it:

- `pushSchema(db)` from `@openprim/auth/engine-custom` does it, on Postgres and D1.
- With Drizzle Kit, make a migration.
- By hand: `ALTER TABLE user_sessions ADD COLUMN unused_refresh_token_hash text`.
- With a table of your own in `schema`, add `unusedRefreshTokenHash: text('unused_refresh_token_hash')`.

Sessions that are there go on. An empty column means that the last answer arrived.

A stolen cookie is still noticed. When an old one comes back after somebody has used the new one, all sessions of the user end. The access token now says which renewal it came with, so the next request of the browser already shows that the answer arrived.
