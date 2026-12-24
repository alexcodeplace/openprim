import type { TransactionalDatabase } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { makePgHarness } from './pg-harness.js'
import { fieldsSchema, type FieldsSchema } from './schema.js'

/** For `describe.each`, so that the same tests run on both databases. */
export async function bothDatabases() {
  const { binding, stop } = await startD1()
  // The tests also write rows of their own, with the types of PostgreSQL.
  const d1 = { db: createD1Client(binding, { schema: fieldsSchema }) as unknown as TransactionalDatabase<FieldsSchema>, teardown: stop }
  return [['PostgreSQL', await makePgHarness()], ['D1', d1]] as const
}
