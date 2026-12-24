/**
 * What a team gets for its money. `@openprim/entitlements` knows who has paid and until when, and `@openprim/metering` counts the reports of the
 * month, so that two requests at the same moment can't go over the limit. A team that has not paid has the free plan.
 */
import { createEntitlements, entitlementTierGrants, type EntitlementDatabase } from '@openprim/entitlements'
import { monthlyLimits } from '@openprim/entitlements/monthly'
import { createMetering } from '@openprim/metering'
import { refusal } from '@openprim/util/calls'
import { sql } from 'drizzle-orm'
import type { Db, On } from './db.js'

const FREE_REPORTS = 3
const PRO = [
  { capability: 'plugin:reports', tier: 'pro', quotaKey: 'reports:month', quotaValue: 500 },
  // API keys and webhooks.
  { capability: 'plugin:integrations', tier: 'pro', quotaKey: '', quotaValue: null },
]

/** It takes a client that knows only its own tables. */
const paidPlans = (on: On) => createEntitlements({ db: on as unknown as EntitlementDatabase })

/** Saves what the plan includes. Run it with your migrations, so that a new number counts for everybody. */
export async function savePlans(db: Db): Promise<void> {
  await db.insert(entitlementTierGrants).values(PRO).onConflictDoUpdate({
    target: [entitlementTierGrants.capability, entitlementTierGrants.tier, entitlementTierGrants.quotaKey],
    set: { quotaValue: sql`excluded.quota_value` },
  })
}

/** In the transaction in which the payment is saved. */
export async function startPro(on: On, teamId: string, until: Date): Promise<void> {
  for (const { capability, tier } of PRO) await paidPlans(on).setTier(teamId, { capability, tier }, { expiresAt: until })
}

export function createPlans(db: Db) {
  const paid = paidPlans(db)
  const hasIntegrations = (teamId: string) => paid.can(teamId, 'plugin:integrations')
  const metering = createMetering({
    db,
    policies: monthlyLimits({
      can: async () => true,
      quota: async (team, key) => (await paid.can(team, 'plugin:reports') ? paid.quota(team, key) : FREE_REPORTS),
    }),
  })
  return {
    metering,
    hasIntegrations,
    async needIntegrations(teamId: string): Promise<void> {
      if (!(await hasIntegrations(teamId))) throw refusal('PLAN_REQUIRED', 402)
    },
    /** For the page of the plan. */
    async show(teamId: string) {
      const { committed, reserved, includedRemaining } = await metering.usage({ subject: { tenantId: teamId, account: teamId }, meter: 'reports', at: new Date() })
      return { plan: await hasIntegrations(teamId) ? 'pro' : 'free', reports: { used: Number(committed + reserved), left: Number(includedRemaining) } }
    },
  }
}

export type Plans = ReturnType<typeof createPlans>
