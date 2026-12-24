import { pglite } from '@openprim/db/pglite'
import { createMetering, meteringSchema, pushSchema as pushMetering } from '@openprim/metering'
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntitlements, entitlementTierGrants, entitlementsSchema, pushSchema as pushTiers } from './index.js'
import { definePlans, isPlanLimitError, isPlanRequiredError, ownerPlans, plansSchema, pushSchema } from './plans.js'

const plans = definePlans({
  free: { features: { api: false, sso: false }, monthly: { reports: 3, emails: 10 }, limits: { seats: 1 } },
  pro: { features: { api: true, sso: false }, monthly: { reports: 500, emails: 1000 }, limits: { seats: 10 } },
  big: { features: { api: true, sso: true }, monthly: { reports: Infinity, emails: 1000 }, limits: { seats: Infinity } },
}, { default: 'free' })

const db = pglite({ ...plansSchema, ...entitlementsSchema, ...meteringSchema })
beforeAll(async () => {
  await pushSchema(db)
  await pushTiers(db)
  await pushMetering(db)
})
afterAll(async () => { await db.$client.close() })
afterEach(() => { vi.useRealTimers() })

const metering = createMetering({ db, policies: plans.monthlyLimits(db) })
const owner = () => `team-${crypto.randomUUID()}`
const report = (account: string, units = 1n) => metering.use({ account, meter: 'reports', units, idempotencyKey: crypto.randomUUID() }, async () => {})
const nowIs = (date: string) => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(date) }) }

describe('the plan of an owner', () => {
  it('is the default one until somebody sets another, and again after null', async () => {
    const team = owner()
    expect(await plans.planOf(db, team)).toEqual({ plan: 'free', until: null })
    await plans.setPlan(db, team, 'pro')
    await plans.setPlan(db, team, 'pro') // the same webhook again
    expect(await plans.planOf(db, team)).toEqual({ plan: 'pro', until: null })
    expect([await plans.can(db, team, 'api'), await plans.can(db, team, 'sso'), await plans.limit(db, team, 'seats')]).toEqual([true, false, 10])
    await plans.setPlan(db, team, null)
    await plans.setPlan(db, team, null)
    expect([await plans.can(db, team, 'api'), await plans.limit(db, team, 'seats')]).toEqual([false, 1])
    expect(await plans.planOf(db, owner())).toEqual({ plan: 'free', until: null })
  })

  it('ends by itself, when nobody calls', async () => {
    const team = owner()
    nowIs('2027-01-10T00:00:00Z')
    const until = new Date('2027-02-10T00:00:00.123Z')
    await plans.setPlan(db, team, 'pro', { until })
    expect(await plans.planOf(db, team)).toEqual({ plan: 'pro', until })
    nowIs('2027-02-10T00:00:00.122Z')
    expect(await plans.can(db, team, 'api')).toBe(true)
    nowIs('2027-02-10T00:00:00.123Z')
    expect(await plans.planOf(db, team)).toEqual({ plan: 'free', until: null })
    expect(await plans.can(db, team, 'api')).toBe(false)
    await plans.setPlan(db, team, 'pro') // without a date it has no end
    expect(await plans.planOf(db, team)).toEqual({ plan: 'pro', until: null })
  })

  it('is part of the transaction of the caller', async () => {
    const team = owner()
    await expect(db.transaction(async (tx) => {
      await plans.setPlan(tx, team, 'pro')
      expect(await plans.can(tx, team, 'api')).toBe(true)
      throw new Error('the payment could not be saved')
    })).rejects.toThrow('the payment could not be saved')
    expect(await plans.can(db, team, 'api')).toBe(false)
  })

  it('is refused under a name that no plan has, and never read as the free one', async () => {
    const team = owner()
    for (const name of ['gold', 'constructor', ''] as string[]) await expect(plans.setPlan(db, team, name)).rejects.toMatchObject({ code: 'ENTITLEMENT_TIER' })
    await db.insert(ownerPlans).values({ owner: team, plan: 'gold' })
    await expect(plans.planOf(db, team)).rejects.toMatchObject({ code: 'ENTITLEMENT_TIER', tier: 'gold' })
  })

  it('needs an owner and a real date', async () => {
    for (const nobody of ['', ' ', undefined as unknown as string]) {
      await expect(plans.setPlan(db, nobody, 'pro')).rejects.toBeInstanceOf(TypeError)
      await expect(plans.can(db, nobody, 'api')).rejects.toBeInstanceOf(TypeError)
    }
    await expect(plans.setPlan(db, owner(), 'pro', { until: new Date('never') })).rejects.toMatchObject({ code: 'ENTITLEMENT_EXPIRY' })
  })

  it('says what is missing', async () => {
    const team = owner()
    const refused = await plans.assertCan(db, team, 'api').catch((error: unknown) => error)
    expect(isPlanRequiredError(refused)).toBe(true)
    expect(refused).toMatchObject({ feature: 'api', publicError: { code: 'PLAN_REQUIRED', status: 402 } })
    await plans.setPlan(db, team, 'pro')
    await plans.assertCan(db, team, 'api')
    await expect(plans.can(db, team, 'reports' as 'api')).rejects.toThrow('no plan has reports in features')
  })
})

describe('extras', () => {
  it('go on top of every plan and survive a change', async () => {
    const team = owner()
    await plans.setExtras(db, team, { features: { sso: true }, monthly: { reports: 2 }, limits: { seats: 5 } })
    await plans.setExtras(db, team, { limits: { seats: 5 } }) // still five, not ten
    expect([await plans.can(db, team, 'sso'), await plans.limit(db, team, 'seats')]).toEqual([true, 6])
    await plans.setPlan(db, team, 'pro')
    expect([await plans.can(db, team, 'sso'), await plans.limit(db, team, 'seats')]).toEqual([true, 15])
    await plans.setPlan(db, team, null)
    expect([await plans.can(db, team, 'sso'), await plans.limit(db, team, 'seats')]).toEqual([true, 6])
    await report(team, 5n)
    await expect(report(team)).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' })
    expect(await plans.limit(db, owner(), 'seats')).toBe(1)
  })

  it('end by themselves, and null takes one away', async () => {
    const team = owner()
    nowIs('2027-01-10T00:00:00Z')
    await plans.setExtras(db, team, { limits: { seats: 5 } }, { until: new Date('2027-01-11T00:00:00Z') })
    await plans.setExtras(db, team, { features: { api: true, sso: true } })
    expect(await plans.limit(db, team, 'seats')).toBe(6)
    nowIs('2027-01-11T00:00:00Z')
    expect(await plans.limit(db, team, 'seats')).toBe(1)
    await plans.setExtras(db, team, { features: { sso: null } })
    expect([await plans.can(db, team, 'api'), await plans.can(db, team, 'sso')]).toEqual([true, false])
    await plans.setExtras(db, team, { features: { sso: true } })
    expect(await plans.can(db, team, 'sso')).toBe(true)
    await plans.setExtras(db, team, {})
  })

  it('are replaced by name, together with their end', async () => {
    const team = owner()
    nowIs('2027-01-10T00:00:00Z')
    await plans.setExtras(db, team, { monthly: { reports: 1 }, limits: { seats: 5 } })
    await plans.setExtras(db, team, { limits: { seats: 2 } }, { until: new Date('2027-01-11T00:00:00Z') })
    expect(await plans.limit(db, team, 'seats')).toBe(3)
    nowIs('2027-01-11T00:00:00Z')
    expect(await plans.limit(db, team, 'seats')).toBe(1)
    await report(team, 4n) // the extra that nobody named again has no end
  })

  it('are refused when nothing has that name, or the number makes no sense', async () => {
    const team = owner()
    for (const wrong of [{ limits: { chairs: 1 } }, { limits: { seats: -1 } }, { limits: { seats: 1.5 } }, { monthly: { reports: Infinity } }, { features: { api: false } }, { limit: { seats: 1 } }]) {
      await expect(plans.setExtras(db, team, wrong as never)).rejects.toBeInstanceOf(TypeError)
    }
    expect(await plans.limit(db, team, 'seats')).toBe(1)
  })
})

describe('monthly limits', () => {
  it('stop at the plan, and what was used stays counted when it goes down', async () => {
    const team = owner()
    await report(team, 3n)
    await expect(report(team)).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' })
    await plans.setPlan(db, team, 'pro')
    await report(team, 100n)
    await plans.setPlan(db, team, null)
    await expect(report(team)).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' })
    const { monthly } = await plans.overview(db, team, { metering, used: { seats: 1 } })
    expect(monthly.reports).toEqual({ limit: 3, used: 103, left: 0 })
    await plans.setPlan(db, team, 'pro')
    expect((await plans.overview(db, team, { metering, used: { seats: 1 } })).monthly.reports).toEqual({ limit: 500, used: 103, left: 397 })
  })

  it('let a call finish that started before the plan went down, and count it', async () => {
    const team = owner()
    await plans.setPlan(db, team, 'pro')
    await metering.use({ account: team, meter: 'reports', units: 100n, idempotencyKey: crypto.randomUUID() }, () => plans.setPlan(db, team, null))
    expect((await plans.overview(db, team, { metering, used: { seats: 1 } })).monthly.reports).toEqual({ limit: 3, used: 100, left: 0 })
    await expect(report(team)).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' })
  })

  it('start again with the first moment of the month in UTC', async () => {
    const team = owner()
    nowIs('2027-01-31T23:59:59.999Z')
    await report(team, 3n)
    await expect(report(team)).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' })
    nowIs('2027-02-01T00:00:00Z')
    await report(team)
    const { monthly, monthlyStartsAgain } = await plans.overview(db, team, { metering, used: { seats: 1 } })
    expect(monthly.reports).toEqual({ limit: 3, used: 1, left: 2 })
    expect(monthlyStartsAgain).toEqual(new Date('2027-03-01T00:00:00Z'))
  })

  it('count without a limit when the plan has none', async () => {
    const team = owner()
    await plans.setPlan(db, team, 'big')
    await report(team, 1_000_000n)
    expect((await plans.overview(db, team, { metering, used: { seats: 400 } }))).toMatchObject({
      monthly: { reports: { limit: null, used: 1_000_000, left: null } }, limits: { seats: { limit: null, used: 400, left: null } },
    })
  })

  it('look at the moment that metering asks about', async () => {
    const team = owner()
    await plans.setPlan(db, team, 'pro', { until: new Date('2027-01-15T00:00:00Z') })
    const { resolve } = plans.monthlyLimits(db)
    expect(await resolve({ account: team }, 'reports', new Date('2027-01-14T23:59:59Z'))).toMatchObject({ includedUnits: 500n, period: { id: '2027-01' } })
    expect(await resolve({ account: team }, 'reports', new Date('2027-01-15T00:00:00Z'))).toEqual({
      meter: 'reports', includedUnits: 3n, overage: 'deny', version: 'free: 3 a month',
      period: { id: '2027-01', startsAt: new Date('2027-01-01T00:00:00Z'), endsAt: new Date('2027-02-01T00:00:00Z') },
    })
    expect(await resolve({ account: team }, 'other' as 'reports', new Date())).toBeNull()
  })
})

describe('the page about the plan', () => {
  it('has everything in one call, and can be sent as JSON', async () => {
    const team = owner()
    nowIs('2026-12-31T23:59:59Z')
    await plans.setPlan(db, team, 'pro', { until: new Date('2027-01-20T00:00:00Z') })
    await report(team, 42n)
    const page = await plans.overview(db, team, { metering, used: { seats: 4 } })
    expect(page).toEqual({
      plan: 'pro',
      until: new Date('2027-01-20T00:00:00Z'),
      features: { api: true, sso: false },
      monthly: { reports: { limit: 500, used: 42, left: 458 }, emails: { limit: 1000, used: 0, left: 1000 } },
      limits: { seats: { limit: 10, used: 4, left: 6 } },
      monthlyStartsAgain: new Date('2027-01-01T00:00:00Z'),
    })
    expect(JSON.parse(JSON.stringify(page))).toMatchObject({ plan: 'pro', until: '2027-01-20T00:00:00.000Z' })
  })

  it('needs no metering when the plans have no monthly limits', async () => {
    const small = definePlans({ free: { features: { api: false } }, pro: { features: { api: true } } }, { default: 'free' })
    expect(await small.overview(db, owner(), {})).toMatchObject({ plan: 'free', features: { api: false }, monthly: {}, limits: {} })
  })
})

describe('assertRoom', () => {
  const add = (team: string, now: number, adding?: number) => db.transaction((tx) => plans.assertRoom(tx, team, 'seats', async () => now, adding))

  it('lets in up to the limit', async () => {
    const team = owner()
    await add(team, 0)
    const full = await add(team, 1).catch((error: unknown) => error)
    expect(isPlanLimitError(full)).toBe(true)
    expect(full).toMatchObject({ limit: 'seats', max: 1, publicError: { code: 'PLAN_LIMIT', status: 402 } })
    await plans.setPlan(db, team, 'pro')
    await add(team, 7, 3)
    await expect(add(team, 7, 4)).rejects.toMatchObject({ code: 'PLAN_LIMIT', max: 10 })
    await plans.setPlan(db, team, 'big')
    await add(team, 1_000_000)
  })

  it('refuses a count that is no number', async () => {
    const team = owner()
    await plans.setPlan(db, team, 'pro')
    for (const now of ['4', Number.NaN, undefined]) {
      await expect(db.transaction((tx) => plans.assertRoom(tx, team, 'seats', async () => now as number))).rejects.toBeInstanceOf(TypeError)
    }
  })

  it('works only where the wait helps', async () => {
    await expect(plans.assertRoom(db as never, owner(), 'seats', async () => 0)).rejects.toMatchObject({ code: 'transaction-capability' })
    for (const isolationLevel of ['repeatable read', 'serializable'] as const) {
      const count = vi.fn(async () => 0)
      await expect(db.transaction((tx) => plans.assertRoom(tx, owner(), 'seats', count), { isolationLevel }), isolationLevel).rejects.toThrow('read committed')
      expect(count).not.toHaveBeenCalled()
    }
    await db.transaction((tx) => plans.assertRoom(tx, owner(), 'seats', async () => 0), { isolationLevel: 'read committed' })
  })
})

describe('definePlans', () => {
  it('refuses plans that do not name the same things, wrong values and an unknown default', () => {
    const define = definePlans as unknown as (plans: unknown, options: unknown) => unknown
    const wrong = [
      [{ free: { limits: { seats: 1 } }, pro: { limits: { seets: 10 } } }, 'free'],
      [{ free: { limits: { seats: -1 } } }, 'free'],
      [{ free: { monthly: { reports: 1.5 } } }, 'free'],
      [{ free: { monthly: { reports: Number.NaN } } }, 'free'],
      [{ free: { features: { api: 1 } } }, 'free'],
      [{ free: { limit: { seats: 1 } } }, 'free'],
    ] as const
    for (const [given, by] of wrong) expect(() => define(given, { default: by }), JSON.stringify(given)).toThrow(TypeError)
    expect(() => define({ free: {} }, { default: 'fre' })).toThrow('unknown entitlement tier: fre')
  })
})

describe('coming from setTier', () => {
  it('keeps the plan, its end and what was used', async () => {
    const team = owner(), until = new Date('2099-01-01T00:00:00Z')
    await db.insert(entitlementTierGrants).values({ capability: 'plugin:reports', tier: 'pro', quotaKey: 'reports:month', quotaValue: 500 })
    await createEntitlements({ db }).setTier(team, { capability: 'plugin:reports', tier: 'pro' }, { expiresAt: until })
    await report(team, 2n)
    // As in the README.
    await db.execute(sql`
      INSERT INTO entitlement_plans (owner, plan, until)
      SELECT account, tier, expires_at FROM entitlements WHERE capability = 'plugin:reports' AND (expires_at IS NULL OR expires_at > now())
      ON CONFLICT (owner) DO NOTHING`)
    expect(await plans.planOf(db, team)).toEqual({ plan: 'pro', until })
    expect((await plans.overview(db, team, { metering, used: { seats: 0 } })).monthly.reports).toEqual({ limit: 500, used: 2, left: 498 })
  })

  it('finds who paid for something that the copied plan does not have', async () => {
    const [copied, missed, longer] = [owner(), owner(), owner()]
    const [soon, late] = [new Date('2098-01-01T00:00:00Z'), new Date('2099-01-01T00:00:00Z')]
    await db.insert(entitlementTierGrants).values({ capability: 'plugin:chat', tier: 'pro' })
    const chat = { capability: 'plugin:chat', tier: 'pro' }
    for (const [team, until] of [[copied, late], [missed, null], [longer, late]] as const) await createEntitlements({ db }).setTier(team, chat, { expiresAt: until })
    await plans.setPlan(db, copied, 'pro', { until: late })
    await plans.setPlan(db, longer, 'pro', { until: soon })
    // As in the README.
    const left = await db.execute<{ account: string }>(sql`
      SELECT account, capability, tier, expires_at FROM entitlements
      WHERE (expires_at IS NULL OR expires_at > now()) AND NOT EXISTS (
        SELECT 1 FROM entitlement_plans
        WHERE owner = account AND plan = tier AND (until IS NULL OR until >= expires_at)
      )`)
    const accounts = left.map(({ account }) => account)
    expect([copied, missed, longer].map((team) => accounts.includes(team))).toEqual([false, true, true])
  })
})
