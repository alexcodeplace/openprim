---
"@openprim/entitlements": minor
---

`monthlyLimits` from `@openprim/entitlements/monthly` connects your plans to `@openprim/metering`, so you don't have to work out the months yourself:

```ts
const metering = createMetering({ db, policies: monthlyLimits(entitlements) })
```

The meter `emails` stops at the quota `emails:month` of the account's plan. The month is the calendar month in UTC. Without a plan, usage is refused.
