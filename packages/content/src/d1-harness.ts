import type { TransactionalDatabase } from '@openprim/db'
import { d1 as openprimD1 } from '@openprim/db/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { startPg } from './pg-harness.js'
import { contentSchema, type ContentSchema } from './schema.js'

/** For `describe.each`, so that the same tests run on both databases. */
export async function bothDatabases() {
  const [{ binding, stop: stopD1 }, { db, dbB, stop }] = [await startD1(), await startPg()]
  // The tests also write rows of their own, with the types of PostgreSQL.
  const d1 = openprimD1(binding, contentSchema) as unknown as TransactionalDatabase<ContentSchema>
  // `other` is a second connection, for two calls at the same moment.
  return [['PostgreSQL', { db, other: dbB, stop }], ['D1', { db: d1, other: d1, stop: stopD1 }]] as const
}
