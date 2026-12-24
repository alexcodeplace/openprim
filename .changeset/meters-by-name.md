---
"@openprim/metering": minor
---

Name your meters, and a wrong name doesn't compile: `PolicyStore<'emails' | 'reports'>`. `createMetering` takes the names from its `policies`, so `plans.monthlyLimits(db)` from `@openprim/entitlements/plans` brings them along. Without names, every text is a meter, as before. If the `resolve` of your own policies already takes only certain names, `metering.use` now takes only those, too.

`pushSchema` takes the one database client of your app, whatever other tables it knows, without a cast.
