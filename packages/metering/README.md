# @openprim/metering

Count emails, credits or tokens for each customer, and stop at what their plan includes. Units are set aside before the work starts, so two jobs at the same time can't go over the limit.

More on the package page: [openprim.net/packages/metering](https://openprim.net/packages/metering)

```sh
npm install @openprim/metering @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { createMetering, meteringSchema, pushSchema, type PolicyStore } from '@openprim/metering'
import { pglite } from '@openprim/db/pglite'

const db = pglite(meteringSchema)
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

declare function sendCampaign(): Promise<number> // your own code: sends at most 50 emails

await metering.use({ account: 'acme', meter: 'emails', units: 50n, idempotencyKey: 'campaign-1' }, async () => {
  const sent = await sendCampaign()
  return BigInt(sent) // the rest is free again. Return nothing when it used all of them
})
```

- **When the work throws, nothing is counted,** and you can try again with the same key. If it can stop halfway, catch the error and
  return what it used until then.
- **Once it has succeeded, it never runs again under this key.** A second call gets the same result without doing the work.
- A second call while the work is running throws `ReservationConflictError`. If a try never ends, for example after a crash, another one
  can start after five minutes. The units stay held until it does, or until `expireStale` runs. Set `maxMs` if your work can take longer.
- Without a plan it throws `EntitlementDeniedError`, and when too little is left `QuotaExhaustedError`, both before the work starts. If
  the work returns more than the plan has left, it throws `QuotaExhaustedError` too, and is counted up to the limit.

## Work that outlives a request

Hold the units first, and count them when the work is done:

```ts
const reservation = await metering.reserve({
  subject: { tenantId: 'acme', account: 'acme' },
  meter: 'emails',
  units: 50n,
  idempotencyKey: 'campaign-2', // the same key again returns the same reservation
  expiresAt: new Date(Date.now() + 60_000),
})
// Do the work, then record what it really used. The rest is released.
await metering.commit(reservation.id, 42n)
```

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

You'll write the `PolicyStore`, which looks up the customer's plan. If your plans are in `@openprim/entitlements` and the limits
are per calendar month, pass `plans.monthlyLimits(db)` of `definePlans` from `@openprim/entitlements/plans` instead. A reservation counts toward the limit until you commit or release it. Call `expireStale` from a scheduled job to clear old ones.

[Usage limits per plan with Postgres and Drizzle](https://openprim.net/guides/usage-limits-per-plan-postgres-drizzle) counts the emails of a campaign, and stops at what the plan has.
