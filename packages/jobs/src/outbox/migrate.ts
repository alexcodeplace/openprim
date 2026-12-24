import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { outboxSchema } from '../outbox.js'

/**
 * Creates the `outbox` table if it doesn't exist. With Drizzle Kit, export `outboxTable` from your schema file instead. Throws when your app
 * has another table with this name.
 */
export async function pushSchema<S extends typeof outboxSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    aggregate_type text NOT NULL,
    aggregate_id text NOT NULL,
    event_type text NOT NULL,
    payload jsonb NOT NULL,
    processed_at timestamptz,
    failed_at timestamptz,
    retry_count integer NOT NULL DEFAULT 0,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`))
  // Fails when a table with this name isn't ours.
  await db.execute(sql`SELECT id, aggregate_type, aggregate_id, event_type, payload, processed_at, failed_at, retry_count, last_error, created_at
    FROM outbox LIMIT 0`)
}
