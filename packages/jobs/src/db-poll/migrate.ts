import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { jobsSchema } from '../db-poll.js'

/** Creates the `jobs` table if it doesn't exist. With Drizzle Kit, export `jobsTable` from your schema file instead. */
export async function pushSchema<S extends typeof jobsSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    type text NOT NULL,
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    scheduled_for timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 5,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    failed_at timestamptz
  )`))
}
