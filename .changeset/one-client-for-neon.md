---
"@openprim/db": minor
"@openprim/auth": patch
"@openprim/billing": patch
"@openprim/forms": patch
"@openprim/jobs": patch
"@openprim/notifications": patch
"@openprim/record-store": patch
"@openprim/tenancy": patch
"@openprim/uploads": patch
---

One client for Neon that can also do transactions: `neon(url, schema)` from `@openprim/db/neon`. A query goes over HTTP, and a transaction opens a connection for itself and closes it at the end. So you no longer need one client for reading and another one for writing, and it fits every package that asks for transactions.

| Before | After |
| --- | --- |
| `import { createNeonHttpClient } from '@openprim/db/postgres/neon-http'` or `'@openprim/db/neon-http'` | `import { neon } from '@openprim/db/neon'` |
| `createNeonHttpClient({ connectionString, schema })` | `neon(connectionString, schema)` |
| `createNeonHttpClient({ connectionString, schema, fetchOptions, logger })` | `neon(connectionString, schema, { fetchOptions, logger })` |
| `createNeonServerlessClient({ connectionString, schema })` for each transaction, and `close()` | `neon(connectionString, schema).transaction(…)` |
| `NeonHttpFetchOptions` | `NeonOptions['fetchOptions']` |

**Update all `@openprim` packages together with this one.** A package from before this change takes `neon` for a client without transactions, and may then write without one.

`createNeonServerlessClient` stays, for connections that you keep open or prepare yourself.
