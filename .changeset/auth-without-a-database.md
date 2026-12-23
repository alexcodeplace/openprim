---
"@openprim/auth": minor
---

Installing `@openprim/auth` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/api-keys`, `/oauth-provider`, `/engine-custom`, `/email-ownership`, `/engine-better-auth` or `/oidc-provider-better-auth`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.

Without an active transaction, `provisionPostgres` of `/email-ownership` throws its own copy of `TransactionCapabilityError`. Recognize it with `isTransactionCapabilityError(error)` or `error.code === 'transaction-capability'`, because `instanceof` with the class from `@openprim/db` is now false.
