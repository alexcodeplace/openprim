---
"@openprim/ledger": minor
---

The ledger only takes a database client that can do transactions, so that an entry is booked once when two callers come at the same moment. With another client, `dbLedger(db)` throws when you call it, before anybody pays, and `appendEntry(db, …)` before it saves anything.

| Before | After |
| --- | --- |
| `appendEntry(db, …)` with `drizzle(…)` from `drizzle-orm/neon-http` | `appendEntry(db, …)` with `neon(url, schema)` from `@openprim/db/neon` |
| `appendEntry(db, …)` with another Drizzle client that can do transactions, such as `drizzle-orm/neon-serverless` | `appendEntry(fromDrizzle(db), …)` with `fromDrizzle` from `@openprim/db`. In a transaction of your own, `fromDrizzle(tx)` |
| the entry was saved without a transaction | `LedgerTransactionError`, with the guard `isLedgerTransactionError` |
