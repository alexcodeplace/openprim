import type { TransactionalDatabase } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { makePgHarness } from './pg-harness.js'
import { menusSchema, type MenusSchema } from './schema.js'

export async function makeD1Harness() {
  const { binding, stop } = await startD1()
  return { db: createD1Client(binding, { schema: menusSchema }), teardown: stop }
}

/** For `describe.each`, so that the same tests run on both databases. */
export async function bothDatabases() {
  const { db, teardown } = await makeD1Harness()
  // The tests also write rows of their own, with the types of PostgreSQL.
  const d1 = { db: db as unknown as TransactionalDatabase<MenusSchema>, teardown }
  return [['PostgreSQL', await makePgHarness()], ['D1', d1]] as const
}
