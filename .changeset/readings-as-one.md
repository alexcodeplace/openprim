---
"@openprim/db": minor
---

`readTogether(db, read)` from `@openprim/db/one-write` reads several things as they were at one moment, on Postgres and on D1. Without transactions for reading, D1 reads until two readings are the same, and throws `ChangedWhileReadingError` when others change something every time.
