---
"@openprim/db": minor
---

`writeOnce(db, { lock }, plan)` from `@openprim/db/one-write` reads, decides and writes as one step, on Postgres and on D1. On Postgres, calls with the same `lock` take turns. On D1, the writes go as one batch that first checks what the plan has read, and when that changed, the plan is made again.
