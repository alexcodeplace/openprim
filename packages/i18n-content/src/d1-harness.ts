import type { TransactionalDatabase } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { makePgHarness } from './pg-harness.js'
import { i18nContentSchema } from './schema.js'

async function makeD1Harness(): ReturnType<typeof makePgHarness> {
  const { binding, stop } = await startD1()
  const db = createD1Client(binding, { schema: i18nContentSchema })
  return { db: db as unknown as TransactionalDatabase, teardown: stop }
}

/** For `describe.each`, so that the same tests run on both databases. */
export async function bothDatabases() {
  return [['PostgreSQL', await makePgHarness()], ['D1', await makeD1Harness()]] as const
}
