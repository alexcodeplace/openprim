/**
 * What a team gets for its money. A team that has not paid has the free plan. `@openprim/metering` counts the reports of the month, so that two
 * requests at the same moment can't go over the limit.
 */
import { definePlans } from '@openprim/entitlements/plans'
import { createMetering } from '@openprim/metering'
import type { Db } from './db.js'

export const plans = definePlans({
  free: { features: { integrations: false }, monthly: { reports: 3 }, limits: { seats: 2 } },
  // API keys and webhooks.
  pro: { features: { integrations: true }, monthly: { reports: 500 }, limits: { seats: 10 } },
}, { default: 'free' })

export const createCounter = (db: Db) => createMetering({ db, policies: plans.monthlyLimits(db) })
export type Counter = ReturnType<typeof createCounter>
