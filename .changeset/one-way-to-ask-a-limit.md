---
"@openprim/db": minor
"@openprim/auth": minor
---

Every limit is asked in the same way, the way of Cloudflare's rate limiter: `limit({ key })` gives `{ success }`. So `rateLimit: env.CODE_LIMITER` fits as it is.

New in `@openprim/db/rate-limit`: `dbRateLimit(db, { name, limit, seconds })` counts in your Postgres or D1, together for all servers. Call `pushSchema(db)` once, or with Drizzle Kit export `rateLimits` from your schema file. The table is called `rate_limit_counts`.

## `createOtpEmail` from `@openprim/auth/otp-email`

| Before | After |
| --- | --- |
| `rateLimit: async (email) => true` when the address may have another code | `rateLimit: { limit: async ({ key }) => ({ success: true }) }`, or `dbRateLimit(db, { name: 'code', limit: 3, seconds: 600 })` |
| The function got the address | `key` is `auth:code:` and the address |
