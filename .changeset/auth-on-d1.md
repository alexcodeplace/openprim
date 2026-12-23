---
"@openprim/auth": minor
---

The custom engine and API keys take a D1 client as it is, without a cast. `pushSchema(db)` creates their tables there, adds what older ones lack and can run again, so an app no longer copies the SQL. For migration files there are `customAuthD1Sql()` and `apiKeysD1Sql()`.

If you made the session tables on D1 yourself, call `pushSchema(db)` once: it adds the three indexes without which every renewal of a session reads the whole table.
