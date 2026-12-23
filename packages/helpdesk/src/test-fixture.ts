import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import type { TransactionalDatabase } from '@openprim/db'
import { withTransactionIdentity } from '@openprim/db'
import { pushSchema } from './migrate.js'
import { helpdeskSchema, type HelpdeskSchema } from './schema.js'

export async function createTestDb(): Promise<TransactionalDatabase<HelpdeskSchema>> {
  const client = new PGlite()
  const db = withTransactionIdentity(drizzle(client, { schema: helpdeskSchema })) as unknown as TransactionalDatabase<HelpdeskSchema>

  await pushSchema(db)

  return db
}
