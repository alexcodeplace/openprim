---
"@openprim/db": minor
---

`lock(tx, name)` from `@openprim/db/locking` lets one transaction after the other do the same work, by a name that you choose. It is held until the transaction ends.

| Before | After |
| --- | --- |
| `await withAdvisoryLock(tx, 7040123n, async () => { … }, 'postgres')` | ``await lock(tx, `invoice-number:${shopId}`)``, and then your own code |
| ``await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 0))`)`` | `await lock(tx, name)`, the same lock |
| `withAdvisoryLock` outside of a transaction, where it ended at once | `lock` throws `TransactionCapabilityError`. Call it inside `db.transaction` and pass `tx` |

`withAdvisoryLock` is removed. On SQLite it did nothing, so there you only leave it out.

A number and a name are two different locks. So while old and new servers run at the same time, one with `withAdvisoryLock` and one with `lock` do not wait for each other. If that must not happen, stop the old servers first.
