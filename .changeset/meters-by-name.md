---
"@openprim/metering": minor
---

With `plans.monthlyLimits(db)` from `@openprim/entitlements/plans`, `createMetering` knows the names of your meters, and a wrong one doesn't compile. With policies that you write yourself, every text is a meter, as before.

`pushSchema` takes the one database client of your app, whatever other tables it knows, without a cast.
