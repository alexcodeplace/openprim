---
"@openprim/entitlements": minor
---

Say what each plan has in one place, with `definePlans` from `@openprim/entitlements/plans`:

```ts
const plans = definePlans({
  free: { features: { api: false }, monthly: { reports: 3 }, limits: { seats: 1 } },
  pro: { features: { api: true }, monthly: { reports: 500 }, limits: { seats: 10 } },
}, { default: 'free' })
```

- `plans.setPlan(tx, owner, 'pro', { until })` gives an owner the whole plan inside your transaction. Null, or a date that has passed, is the default plan.
- `plans.can`, `plans.assertCan` and `plans.limit` ask about it, and `plans.assertRoom` keeps two people from taking the last seat.
- `plans.monthlyLimits(db)` is for `createMetering`. What was used this month stays counted when the plan changes.
- `plans.setExtras` gives one customer more, on top of every plan, for ever or until a date.
- `plans.overview` has everything for the page about the plan: each limit with what is used and what is left, and when the month starts again.

It has two tables of its own, `entitlement_plans` and `entitlement_extras`. If you don't use it, you need no migration, and `setTier` works as before. The README says how to move.

`createEntitlements` takes the one database client of your app now, and any transaction of it, without a cast. `setTier` also works with a client that has no transactions.
