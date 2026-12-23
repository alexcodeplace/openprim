import { createMetering, isEntitlementDeniedError, isQuotaExhaustedError, meteringSchema, pushSchema } from '@openprim/metering'
import { createPgliteClient } from '@openprim/db/pglite'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createEntitlements } from './index.js'
import { monthlyLimits } from './monthly.js'
import { createTestDb, seedTierGrant, setTestNow } from './test-fixture.js'

const usageDb = createPgliteClient({ schema: meteringSchema })
await pushSchema(usageDb)
afterAll(async () => { await usageDb.$client.close() })

async function shop() {
  const db = await createTestDb()
  for (const [tier, quotaValue] of [['free', 100], ['pro', 1000], ['none', 0]] as const) {
    await seedTierGrant(db, { capability: 'plugin:emails', tier, quotaKey: 'emails:month', quotaValue })
  }
  const plans = createEntitlements({ db })
  const account = crypto.randomUUID()
  let now = new Date()
  const metering = createMetering({ db: usageDb, policies: monthlyLimits(plans), clock: () => now })
  let holds = 0
  return {
    plan: (tier: string, expiresAt?: Date) => plans.setTier(account, { capability: 'plugin:emails', tier }, { expiresAt: expiresAt ?? null }),
    /** Sends this many at that time, and tells how it went. */
    async send(units: number, at: Date = now) {
      now = at
      setTestNow(db, at)
      try {
        const hold = await metering.reserve({ subject: { tenantId: account, account }, meter: 'emails', units: BigInt(units), idempotencyKey: `${account}-${holds++}`, expiresAt: new Date(at.getTime() + 60_000) })
        await metering.commit(hold.id, BigInt(units))
        return 'sent'
      } catch (error) {
        if (isQuotaExhaustedError(error)) return 'used up'
        if (isEntitlementDeniedError(error)) return 'refused'
        throw error
      }
    },
  }
}

describe('monthlyLimits with metering', () => {
  it('stops at what the plan includes, and starts again on the first of the next month in UTC', async () => {
    const { plan, send } = await shop()
    await plan('free')
    const lastMoment = new Date('2027-01-31T23:59:59.999Z'), first = new Date('2027-02-01T00:00:00.000Z')
    expect(await send(60, new Date('2027-01-01T00:00:00.000Z'))).toBe('sent')
    expect(await send(41, lastMoment)).toBe('used up')
    expect(await send(40, lastMoment)).toBe('sent')
    expect(await send(1, lastMoment)).toBe('used up')
    expect(await send(100, first)).toBe('sent')
    expect(await send(1, first)).toBe('used up')
  })

  it('follows a change of plan within the month', async () => {
    const { plan, send } = await shop()
    await plan('free')
    expect(await send(100)).toBe('sent')
    expect(await send(1)).toBe('used up')
    await plan('pro')
    expect(await send(900)).toBe('sent')
    expect(await send(1)).toBe('used up')
  })

  it('refuses without a plan or after it ended, and calls a plan with 0 used up', async () => {
    const { plan, send } = await shop()
    expect(await send(1)).toBe('refused')
    await plan('free', new Date(Date.now() - 1000))
    expect(await send(1)).toBe('refused')
    await plan('none')
    expect(await send(1)).toBe('used up')
  })
})

describe('monthlyLimits', () => {
  const limits = monthlyLimits({ can: async (_account, capability) => capability === 'plugin:emails', quota: async (_account, key) => key === 'emails:sent:month' ? 5 : 0 })

  it('knows the month in every time zone and across the year', async () => {
    const limit = await limits.resolve({ account: 'a' }, 'emails', new Date('2026-12-31T23:30:00-02:00'))
    expect(limit?.period).toEqual({ id: '2027-01', startsAt: new Date('2027-01-01T00:00:00Z'), endsAt: new Date('2027-02-01T00:00:00Z') })
    expect((await limits.resolve({ account: 'a' }, 'emails', new Date('2026-12-05T00:00:00Z')))?.period.endsAt).toEqual(new Date('2027-01-01T00:00:00Z'))
  })

  it.each([
    ['Pacific/Kiritimati', '2026-12-31T12:00:00Z', { id: '2026-12', startsAt: new Date('2026-12-01T00:00:00Z'), endsAt: new Date('2027-01-01T00:00:00Z') }], // January there
    ['Pacific/Pago_Pago', '2027-01-01T05:00:00Z', { id: '2027-01', startsAt: new Date('2027-01-01T00:00:00Z'), endsAt: new Date('2027-02-01T00:00:00Z') }], // still December there
  ])('counts months in UTC on a server in %s', async (zone, moment, period) => {
    vi.stubEnv('TZ', zone)
    try {
      const at = new Date(moment)
      expect(at.getMonth(), 'the time zone has no effect here').not.toBe(at.getUTCMonth())
      expect((await limits.resolve({ account: 'a' }, 'emails', at))?.period).toEqual(period)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('takes a meter with a colon, as quota does', async () => {
    expect(await limits.resolve({ account: 'a' }, 'emails:sent', new Date())).toMatchObject({ meter: 'emails:sent', includedUnits: 5n, version: '5 a month' })
    expect(await limits.resolve({ account: 'a' }, 'seats', new Date())).toBeNull()
  })
})
