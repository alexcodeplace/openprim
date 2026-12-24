import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { createMetering, meteringSchema, pushSchema as pushMetering } from '@openprim/metering'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { createEntitlements, entitlementsSchema } from './index.js'
import { definePlans, plansSchema, pushSchema } from './plans.js'

const projects = pgTable('projects', { id: text('id').primaryKey() })
const schema = { projects, ...entitlementsSchema, ...plansSchema, ...meteringSchema }
declare const db: TransactionalDatabase<typeof schema>
declare const on: Querier<typeof schema>
declare const tx: PostgresTransaction<typeof schema>
// The transaction of another package knows only the tables of that package.
declare const otherTx: PostgresTransaction<{ projects: typeof projects }>

const plans = definePlans({
  free: { features: { api: false }, monthly: { reports: 3 }, limits: { seats: 1 } },
  pro: { features: { api: true }, monthly: { reports: 500 }, limits: { seats: 10 } },
}, { default: 'free' })

// The page with the prices reads the same object as the checks.
const contents = { free: {}, pro: { features: { api: true }, limits: { seats: 10 } } }
export const seatsOf = (on: Querier<typeof schema>): Promise<number> => definePlans(contents, { default: 'free' }).limit(on, 'team', 'seats')

// Every plan names the same things.
// @ts-expect-error 'seets' is missing in one plan, and 'seats' in the other
definePlans({ free: { limits: { seats: 1 } }, pro: { limits: { seets: 10 } } }, { default: 'free' })
// @ts-expect-error there is no such plan
definePlans({ free: {}, pro: {} }, { default: 'fre' })

export async function onChange(sub: { owner: string; plan: string; active: boolean; until: Date }) {
  await plans.setPlan(otherTx, sub.owner, sub.active ? sub.plan : null, { until: sub.until })
}

export async function names() {
  await plans.setPlan(tx, 'team', 'pro')
  await plans.setPlan(tx, 'team', null)
  // @ts-expect-error there is no such plan
  await plans.setPlan(tx, 'team', 'por')
  await plans.can(db, 'team', 'api')
  // @ts-expect-error a limit is not a feature
  await plans.can(db, 'team', 'seats')
  // @ts-expect-error there is no such limit
  await plans.limit(db, 'team', 'seets')
  // @ts-expect-error there is no such feature
  await plans.setExtras(db, 'team', { features: { apy: true } })
  // @ts-expect-error a client is not a transaction, and the wait would end at once
  await plans.assertRoom(db, 'team', 'seats', async () => 0)
  await plans.assertRoom(tx, 'team', 'seats', async () => 0)

  const metering = createMetering({ db, policies: plans.monthlyLimits(db) })
  await metering.use({ account: 'team', meter: 'reports', units: 1n, idempotencyKey: 'a' }, async () => {})
  // @ts-expect-error there is no such limit
  await metering.use({ account: 'team', meter: 'reprots', units: 1n, idempotencyKey: 'a' }, async () => {})

  const page = await plans.overview(db, 'team', { metering, used: { seats: 1 } })
  const left: number | null = page.monthly.reports.left
  const plan: 'free' | 'pro' = page.plan
  // @ts-expect-error the page shows how many seats are used
  await plans.overview(db, 'team', { metering })
  return { left, plan }
}

/** The one client of an app, and its transaction, without a cast. */
export async function oneClient() {
  await pushSchema(db)
  await pushMetering(db)
  await pushMetering(on)
  createEntitlements({ db })
  createEntitlements({ db: on })
  createEntitlements({ db: tx })
}
