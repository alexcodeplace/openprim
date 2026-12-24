import type { TransactionalDatabase } from '@openprim/db'
import { d1 as openprimD1 } from '@openprim/db/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { makePgHarness } from './pg-harness.js'
import { fieldsSchema, type FieldsSchema } from './schema.js'

/** For `describe.each`, so that the same tests run on both databases. */
export async function bothDatabases() {
  const { binding, stop } = await startD1()
  // The tests also write rows of their own, with the types of PostgreSQL.
  const d1 = { db: openprimD1(binding, fieldsSchema) as unknown as TransactionalDatabase<FieldsSchema>, teardown: stop }
  return [['PostgreSQL', await makePgHarness()], ['D1', d1]] as const
}
