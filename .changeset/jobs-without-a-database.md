---
"@openprim/jobs": minor
---

Installing `@openprim/jobs` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/db-poll`, `/db-poll/leases`, `/outbox` or `/retry`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.

Without an active transaction, the functions of `/db-poll/leases` and `/retry` throw their own copy of `TransactionCapabilityError`. Recognize it with `isTransactionCapabilityError(error)` or `error.code === 'transaction-capability'`, because `instanceof` with the class from `@openprim/db` is now false.
