import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { RecordStoreSchema } from './table.js'

/** Creates the `record_store` table if it doesn't exist. With Drizzle Kit, export `recordStoreTable` from your schema file instead. */
export async function pushSchema<S extends RecordStoreSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS record_store (
    seq bigserial PRIMARY KEY,
    id text NOT NULL,
    created_at_ms bigint NOT NULL,
    record jsonb NOT NULL
  )`))
  await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS record_store_created_at_ms_seq_idx ON record_store (created_at_ms DESC, seq DESC)`))
}
