# @openprim/entitlements

Entitlements for your plans: who's on which plan, until when, and what it includes.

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

Add each tier to `entitlement_tier_grants` before you call `setTier` with it. `quota` finds the capability from the part of the key before the colon, so `seats:max` belongs to `plugin:seats`. It returns 0 when the account has no active grant. To count usage, add [`@openprim/metering`](https://www.npmjs.com/package/@openprim/metering).
