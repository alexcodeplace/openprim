import type { TransactionalDatabase } from '@openprim/db'
import { d1 as openprimD1 } from '@openprim/db/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { makePgHarness } from './pg-harness.js'
import { visitsCounts, visitsDays, visitsSchema, type VisitsSchema } from './schema.js'

/** For the tests, the types of PostgreSQL fit both databases. */
export type TestDb = TransactionalDatabase<VisitsSchema>

export async function makeD1Harness() {
  const { binding, stop } = await startD1()
  return { db: openprimD1(binding, visitsSchema) as unknown as TestDb, binding, teardown: stop }
}

/** For `describe.each`, so that the same tests run on both databases. PostgreSQL has several connections, so that writers really meet. */
export async function bothDatabases() {
  return [['PostgreSQL', await makePgHarness({ poolMax: 8 })], ['D1', await makeD1Harness()]] as const
}

/** One view of a page. With `from` it is also a visit. */
export const look = (page: string, from?: string, missed?: string) => ({ page, missed, arrived: from !== undefined, from: from ?? '' })

export const daysOf = async (db: TestDb) => (await db.select().from(visitsDays)).sort((a, b) => (a.day < b.day ? -1 : 1))

/** The details as "page /about 2", in one order. */
export const detailsOf = async (db: TestDb) =>
  (await db.select().from(visitsCounts)).map(({ kind, name, amount }) => `${kind} ${name} ${amount}`).sort()

export async function empty(db: TestDb): Promise<void> {
  await db.delete(visitsDays)
  await db.delete(visitsCounts)
}
