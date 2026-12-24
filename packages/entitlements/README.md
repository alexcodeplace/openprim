# @openprim/entitlements

Say in one place what each plan of your app has. Then ask whether a team may use a feature, stop it at its limits, and show it what is left. A team without a plan has the free one.

More on the package page: [openprim.net/packages/entitlements](https://openprim.net/packages/entitlements)

```sh
npm install @openprim/entitlements @openprim/metering @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { definePlans, plansSchema, pushSchema } from '@openprim/entitlements/plans'
import { createMetering, meteringSchema, pushSchema as pushMetering } from '@openprim/metering'
import { pglite } from '@openprim/db/pglite'

const plans = definePlans({
  free: { features: { api: false }, monthly: { reports: 3 }, limits: { seats: 1 } },
  pro: { features: { api: true }, monthly: { reports: 500 }, limits: { seats: 10 } },
}, { default: 'free' })

const db = pglite({ ...plansSchema, ...meteringSchema })
await pushSchema(db) // creates the tables, once
await pushMetering(db)
const metering = createMetering({ db, policies: plans.monthlyLimits(db) })

await plans.can(db, 'team-1', 'api') // false, because the team has the free plan
await plans.setPlan(db, 'team-1', 'pro')
await plans.can(db, 'team-1', 'api') // true

// Counts one report. Throws when the month is used up, before the work starts.
await metering.use({ account: 'team-1', meter: 'reports', units: 1n, idempotencyKey: 'report-1' }, async () => {
  // make the report
})

await plans.overview(db, 'team-1', { metering, used: { seats: 4 } })
// { plan: 'pro', until: null, features: { api: true },
//   monthly: { reports: { limit: 500, used: 1, left: 499 } }, limits: { seats: { limit: 10, used: 4, left: 6 } },
//   monthlyStartsAgain: the first of next month }
```

- `features` are on or off, `monthly` counts through a calendar month in UTC, and `limits` are how many there can be at the same time.
- Every plan names the same things, and a wrong name doesn't compile. Leave out a whole part, such as `limits`, and the plan has none of it. Write `Infinity` for no limit: `overview` then says `limit: null`.
- The owner of a plan is any text, such as the ID of a team or of a person. Your app checks who may ask.

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`. With Drizzle Kit, export `ownerPlans` and `ownerExtras` from your schema file instead of calling `pushSchema`. Without monthly limits you don't need `@openprim/metering`.

## The page with the prices

Keep the object in a variable, and the page shows the same numbers that the checks use:

```ts
export const contents = {
  free: { features: { api: false }, monthly: { reports: 3 }, limits: { seats: 1 } },
  pro: { features: { api: true }, monthly: { reports: 500 }, limits: { seats: 10 } },
}
export const plans = definePlans(contents, { default: 'free' })

for (const [name, { features, monthly, limits }] of Object.entries(contents)) {
  // one column: the name, the price, monthly.reports, limits.seats, and features.api as a check mark
}
```

Only `features`, `monthly` and `limits` belong in a plan, and anything else throws when your app starts. Keep titles, texts and prices in an object of their own, by the name of the plan. If you send `contents` to the browser as JSON, `Infinity` arrives there as null.

For somebody who is signed in, `planOf` says which column is theirs, and `overview` has everything for the page about their plan.

## When somebody pays, and when they stop

Call `setPlan` in the transaction that saves the subscription. Null is the default plan, so nobody is ever left with nothing:

```ts
await db.transaction(async (tx) => {
  // save the subscription here
  await plans.setPlan(tx, subscription.owner, subscription.active ? subscription.plan : null, { until: subscription.until })
})
```

- **The last call counts,** and the same call again changes nothing. If somebody can have two subscriptions, pass the plan that they have now, not the one of the subscription that has just ended.
- **`until` is for the case that nobody calls.** From then on the owner has the default plan. Set it to the end of the time that is paid, plus the days you give a card that was refused at first.
- **What was used this month stays counted.** Whoever used 200 reports and goes back to 3 has none left until next month.
- `plan` can be a text from your database. A name that isn't in `definePlans` throws `EntitlementTierError`, also when you read it. So keep a plan there as long as somebody has it.

## Features and limits

`assertCan` throws `PlanRequiredError` when the plan doesn't have a feature. Two people can take the last seat at the same moment, so add one like this:

```ts
await db.transaction(async (tx) => {
  await plans.assertRoom(tx, teamId, 'seats', () => tx.$count(members, eq(members.teamId, teamId)))
  await tx.insert(members).values({ teamId, userId })
})
```

Count with `tx`. Everybody else who adds a seat to this team waits until your transaction has ended, and then counts. When the plan is full, it throws `PlanLimitError`. Add seats with the isolation level `read committed` everywhere, which is the usual one in Postgres. `assertRoom` refuses `repeatable read`, but not `serializable`: a transaction with that level can count what was there before it waited, and give away a seat too many. A team that goes down to a smaller plan keeps the seats it has and gets no new ones.

A month that is used up throws `QuotaExhaustedError`, from `metering`. `overview` shows what was used under the owner, so don't pass another `tenantId` to `metering`. All three errors can lead to the page with the prices:

```ts
import { isPlanLimitError, isPlanRequiredError } from '@openprim/entitlements/plans'
import { isQuotaExhaustedError } from '@openprim/metering'

const needsMore = (error: unknown) => isPlanRequiredError(error) || isPlanLimitError(error) || isQuotaExhaustedError(error)
```

The first two have the status 402, and the third has 429.

[Usage limits per plan with Postgres and Drizzle](https://openprim.net/guides/usage-limits-per-plan-postgres-drizzle) stops a campaign when the emails of the month are used up, and sends it after the upgrade.

## More for one customer

```ts
await plans.setExtras(db, 'team-1', { limits: { seats: 5 }, features: { api: true } })
await plans.setExtras(db, 'team-1', { limits: { seats: 2 } }, { until: new Date('2030-01-01') })
await plans.setExtras(db, 'team-1', { features: { api: null } }) // takes it away again
```

An extra goes on top of the plan and stays when the plan changes. It can only add. A call replaces the extras that it names, together with their `until`, and leaves the others: `seats: 5` is five more, and the second line makes that two more until 2030, and none after that. Without `until`, an extra has no end.

`setPlan` and `setExtras` don't ask who calls. Call them where a payment arrives, or from an admin page that checks who is there, and never with a plan or a number that the customer has sent.

## If you use `setTier`

`createEntitlements`, `setTier` and `monthlyLimits` work as before, and you don't have to change anything. To move to `definePlans`:

1. Write your tiers in `definePlans`, under the same names. The quota `reports:month` becomes `monthly: { reports: … }`, the capability `plugin:api` becomes `features: { api: true }`, and other quotas become `limits`. Add a default plan, with nothing in it if you have no free one.
2. Create the two new tables. Keep your calls of `setTier` and `revoke`, and next to them call `setPlan` once, with the plan that the account has after the change and its `expiresAt` as `until`. Pass null only when nothing is left.
3. When that runs on all your servers, copy what your customers have now. Without this step they would all have the default plan:

   ```sql
   INSERT INTO entitlement_plans (owner, plan, until)
   SELECT account, tier, expires_at FROM entitlements
   WHERE capability = 'plugin:reports' AND (expires_at IS NULL OR expires_at > now())
   ON CONFLICT (owner) DO NOTHING
   ```

   Take a capability that every paid tier has. An account with different tiers for different capabilities has one plan now, so choose it, and give the rest with `setExtras`. This finds everybody who has something that their new plan doesn't cover, or not for as long:

   ```sql
   SELECT account, capability, tier, expires_at FROM entitlements
   WHERE (expires_at IS NULL OR expires_at > now()) AND NOT EXISTS (
     SELECT 1 FROM entitlement_plans
     WHERE owner = account AND plan = tier AND (until IS NULL OR until >= expires_at)
   )
   ```

   `SELECT DISTINCT plan FROM entitlement_plans` must give only names that are in `definePlans`.
4. Only then pass `plans.monthlyLimits(db)` to `createMetering`, and ask `plans.can` and `plans.limit`. What was used this month stays counted, because the meter has the same name. Somebody without a plan has the default one now. With nothing in it, `metering` throws `QuotaExhaustedError` for them and no longer `EntitlementDeniedError`.
5. When nothing asks `createEntitlements` any more, take out `setTier` and `revoke`.

This is how `setTier` works on its own:

```ts
import { createEntitlements, entitlementsSchema, entitlementTierGrants, pushSchema } from '@openprim/entitlements'
import { pglite } from '@openprim/db/pglite'

const db = pglite(entitlementsSchema)
await pushSchema(db) // creates the tables, once
const entitlements = createEntitlements({ db })

// What the tier includes. You fill this table.
await db.insert(entitlementTierGrants).values({
  capability: 'plugin:seats', tier: 'pro', quotaKey: 'seats:max', quotaValue: 10,
})

await entitlements.setTier('account-1', { capability: 'plugin:seats', tier: 'pro' }, { expiresAt: new Date('2030-01-01') })

await entitlements.can('account-1', 'plugin:seats') // true until it expires or is revoked
await entitlements.quota('account-1', 'seats:max') // 10
```

Add each tier to `entitlement_tier_grants` before you call `setTier` with it. `quota` finds the capability from the part of the key before the colon, so `seats:max` belongs to `plugin:seats`. It returns 0 when the account has no active grant.

### Monthly limits with `setTier`

To count usage and stop at the plan's limit, add [`@openprim/metering`](https://www.npmjs.com/package/@openprim/metering). `monthlyLimits` tells it what each plan includes:

```ts
import { monthlyLimits } from '@openprim/entitlements/monthly'
import { createMetering } from '@openprim/metering'

await db.insert(entitlementTierGrants).values({
  capability: 'plugin:emails', tier: 'pro', quotaKey: 'emails:month', quotaValue: 1000,
})

const metering = createMetering({ db, policies: monthlyLimits(entitlements) })
```

The meter `emails` reads the quota `emails:month`. `metering` refuses an account without a plan with `EntitlementDeniedError`, and
one that has used everything with `QuotaExhaustedError`. The month is the calendar month in UTC, not the month since somebody
subscribed. A new plan counts at once, together with what was used this month. The plan belongs to the `account`, and `metering` counts
each `tenantId` by itself, so always use the same `tenantId` for an account. For other periods, write the `policies` yourself.
