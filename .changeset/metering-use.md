---
"@openprim/metering": minor
---

`metering.use` holds units, does the work and counts them, in one call:

```ts
await metering.use({ account: 'acme', meter: 'emails', units: 50n, idempotencyKey: 'campaign-1' }, async () => {
  const sent = await sendCampaign()
  return BigInt(sent) // or nothing, when it used all of them
})
```

- When the work throws, the units are free again and you can try once more with the same key.
- Once it has succeeded, the work never runs again under this key.
- `account` is enough. Add `tenantId` if you count per account within a tenant.

`reserve`, `commit` and `release` stay for work that outlives a request.
