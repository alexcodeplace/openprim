import { createMetering, meteringSchema, pushSchema as pushMetering } from '@openprim/metering'
import { eq, sql } from 'drizzle-orm'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startPg } from './pg-harness.js'
import { definePlans, plansSchema, pushSchema } from './plans.js'

const members = pgTable('team_members', { team: text('team').notNull(), name: text('name').notNull() })
const schema = { ...plansSchema, ...meteringSchema, members }
const plans = definePlans({
  free: { monthly: { reports: 3 }, limits: { seats: 3 } },
  pro: { monthly: { reports: 500 }, limits: { seats: 10 } },
}, { default: 'free' })

let pg: Awaited<ReturnType<typeof startPg<typeof schema>>>
beforeAll(async () => {
  pg = await startPg(schema, { poolMax: 8 })
  await pushSchema(pg.db)
  await pushMetering(pg.db)
  await pg.db.execute(sql`CREATE TABLE team_members (team text NOT NULL, name text NOT NULL)`)
})
afterAll(async () => { await pg?.stop() })

const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) })
const ten = Array.from({ length: 10 }, (_, index) => index)

describe('many calls at once on Postgres', () => {
  it('never give away more seats than the plan has', async () => {
    const join = (team: string, name: string) => pg.db.transaction(async (tx) => {
      await plans.assertRoom(tx, team, 'seats', async () => {
        const now = (await tx.select().from(members).where(eq(members.team, team))).length
        await wait(20) // time for the others to count the same
        return now
      })
      await tx.insert(members).values({ team, name })
    })
    const calls = await Promise.allSettled(ten.flatMap((index) => [join('a', `${index}`), join('b', `${index}`)]))
    for (const team of ['a', 'b']) expect(await pg.db.select().from(members).where(eq(members.team, team))).toHaveLength(3)
    const refused = calls.filter((call) => call.status === 'rejected')
    expect(refused).toHaveLength(14)
    for (const { reason } of refused) expect(reason).toMatchObject({ code: 'PLAN_LIMIT', max: 3 })
  })

  it('never use more in a month than the plan has', async () => {
    const metering = createMetering({ db: pg.db, policies: plans.monthlyLimits(pg.db) })
    const calls = await Promise.allSettled(ten.map((index) => metering.use({ account: 'c', meter: 'reports', units: 1n, idempotencyKey: `report-${index}` }, () => wait(20) as Promise<void>)))
    expect(calls.filter(({ status }) => status === 'fulfilled')).toHaveLength(3)
    for (const call of calls) if (call.status === 'rejected') expect(call.reason).toMatchObject({ code: 'QUOTA_EXHAUSTED' })
    expect((await plans.overview(pg.db, 'c', { metering, used: { seats: 0 } })).monthly.reports).toEqual({ limit: 3, used: 3, left: 0 })
  })

  it('set the first plan and the same extra of an owner without a conflict', async () => {
    await Promise.all(ten.flatMap(() => [plans.setPlan(pg.db, 'd', 'pro'), plans.setExtras(pg.db, 'd', { limits: { seats: 5 } })]))
    expect(await plans.planOf(pg.db, 'd')).toEqual({ plan: 'pro', until: null })
    expect(await plans.limit(pg.db, 'd', 'seats')).toBe(15)
  })
})
