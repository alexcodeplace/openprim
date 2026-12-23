import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { apiKeysCreationSql, type ApiKeysSchema } from './schema.js'

/** Creates the `api_keys` table if it doesn't exist. With Drizzle Kit, export `apiKeys` from your schema file instead. */
export async function pushSchema<S extends ApiKeysSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(apiKeysCreationSql()))
}
