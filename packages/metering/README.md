# @openprim/metering

Usage metering and limits: counts what each customer uses and stops it at the plan's limit.

More on the package page: [openprim.net/packages/metering](https://openprim.net/packages/metering)

```sh
npm install @openprim/metering @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { createMetering, meteringSchema, pushSchema, type PolicyStore } from '@openprim/metering'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: meteringSchema })
await pushSchema(db)

const policies: PolicyStore = {
  // Read the customer's plan here. Returning null refuses the request.
  resolve: async (_subject, meter) => ({
    meter,
    includedUnits: 1_000n,
    overage: 'deny',
    period: { id: '2026', startsAt: new Date('2026-01-01'), endsAt: new Date('2027-01-01') },
    version: 'starter-1',
  }),
}
const metering = createMetering({ db, policies })

const reservation = await metering.reserve({
  subject: { tenantId: 'acme', account: 'acme' },
  meter: 'emails',
  units: 50n,
  idempotencyKey: 'campaign-1', // the same key again returns the same reservation
  expiresAt: new Date(Date.now() + 60_000),
})
// Do the work, then record what it really used. The rest is released.
await metering.commit(reservation.id, 42n)
```

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

You'll write the `PolicyStore`, which looks up the customer's plan. If your plans are in `@openprim/entitlements` and the limits
are per calendar month, use `monthlyLimits` from `@openprim/entitlements/monthly` instead. A reservation counts toward the limit until you commit or release it. Call `expireStale` from a scheduled job to clear old ones.
