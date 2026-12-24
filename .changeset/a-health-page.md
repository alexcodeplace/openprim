---
"@openprim/util": minor
"@openprim/db": minor
"@openprim/cache": minor
---

A health page in one line. `handleHealth` answers with 200, or with 503 when something is down:

```ts
app.get('/health', () => handleHealth([dbHealth(db), cacheHealth(cache)]))
```

A check of your own only has to throw when something is wrong. One that takes longer than 5 seconds is down, so the page answers also when the database hangs. `dbHealth` works on D1 too, and `cacheHealth` on Cloudflare KV.

| Before | After |
| --- | --- |
| `import { healthCheck } from '@openprim/db/health'` | `import { dbHealth } from '@openprim/db/health'` |
| `healthCheck(db, { name: 'primary' })` | `dbHealth(db, 'primary')` |
| `import { healthCheck } from '@openprim/cache/health'` | `import { cacheHealth } from '@openprim/cache/health'` |
| `healthCheck(backend, { name, key, ttlSeconds })` | `cacheHealth(cache, name)`, with the finished cache. It takes a new key each time and keeps it for 60 seconds at most |
| `await healthCheck(db).check()`, which gave the result | `(await aggregateHealth([dbHealth(db)])).checks[0]` |
| `{ name: 'mail', check: async () => ({ name: 'mail', status: 'ok' }) }` | `{ name: 'mail', check: async () => { await ping() } }`, or return `{ status, detail }` |
| Your own `Response` around `aggregateHealth` | `handleHealth(checks)` |
| `detail` was `query failed` or `probe failed` | `check failed`, or `no answer in time` |
| `DbHealthOptions`, `CacheHealthOptions` | removed |
