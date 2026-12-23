import type { EntitlementsService } from './types.js'

/** What a plan allows for one calendar month in UTC. It has the shape of `EntitlementPolicy` in `@openprim/metering`. */
export type MonthlyLimit = {
  meter: string
  includedUnits: bigint
  overage: 'deny'
  period: { id: string; startsAt: Date; endsAt: Date }
  version: string
}

export type MonthlyLimits = {
  resolve(subject: { account: string }, meter: string, at: Date): Promise<MonthlyLimit | null>
}

/**
 * The `policies` for `createMetering`. The meter `emails` needs the capability `plugin:emails`, and its limit is the quota
 * `emails:month`. Without a plan it's refused, and with a plan without that quota nothing is included.
 */
export function monthlyLimits(plans: Pick<EntitlementsService, 'can' | 'quota'>): MonthlyLimits {
  return {
    async resolve({ account }, meter, at) {
      if (!(await plans.can(account, `plugin:${meter.split(':', 1)[0]}`))) return null
      const included = await plans.quota(account, `${meter}:month`)
      const [year, month] = [at.getUTCFullYear(), at.getUTCMonth()]
      return {
        meter,
        includedUnits: BigInt(included),
        overage: 'deny',
        period: { id: at.toISOString().slice(0, 7), startsAt: new Date(Date.UTC(year, month)), endsAt: new Date(Date.UTC(year, month + 1)) },
        version: `${included} a month`,
      }
    },
  }
}
