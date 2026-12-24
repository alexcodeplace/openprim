# @openprim/entitlements

It knows which plan a customer has, until when, and what the plan includes. Ask `can` before you show a feature, and `quota` for a number, such as how many seats they get.

More on the package page: [openprim.net/packages/entitlements](https://openprim.net/packages/entitlements)

```sh
npm install @openprim/entitlements @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { createEntitlements, entitlementsSchema, entitlementTierGrants, pushSchema } from '@openprim/entitlements'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: entitlementsSchema })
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

With Drizzle Kit, export the tables from your schema file instead of calling `pushSchema`. The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

Add each tier to `entitlement_tier_grants` before you call `setTier` with it. `quota` finds the capability from the part of the key before the colon, so `seats:max` belongs to `plugin:seats`. It returns 0 when the account has no active grant.

## Monthly limits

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
