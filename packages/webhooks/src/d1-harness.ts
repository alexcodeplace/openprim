import type { TransactionalDatabase } from '@openprim/db'
import { d1 as openprimD1 } from '@openprim/db/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { pushSchema } from './migrate.js'
import { makePgHarness } from './pg-harness.js'
import { webhooksSchema, type WebhooksSchema } from './schema.js'

/** Both databases with their tables, for `describe.each`. PostgreSQL has several connections, so that calls at the same moment do meet. */
export async function bothDatabases() {
  const { binding, stop } = await startD1()
  // The tests also run queries of their own, with the types of PostgreSQL.
  const d1 = { db: openprimD1(binding, webhooksSchema) as unknown as TransactionalDatabase<WebhooksSchema>, teardown: stop }
  const postgres = await makePgHarness({ poolMax: 4 })
  for (const { db } of [d1, postgres]) {
    await pushSchema(db)
    await pushSchema(db) // can run again
  }
  return [['PostgreSQL', postgres], ['D1', d1]] as const
}
