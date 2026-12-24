import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { HelpdeskSchema } from './schema.js'

/** Creates the four tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends HelpdeskSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS support_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_type text NOT NULL,
    parent_id text NOT NULL,
    author_type text NOT NULL,
    body text NOT NULL,
    visibility text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS support_state_transitions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_type text NOT NULL,
    parent_id text NOT NULL,
    from_status text NOT NULL,
    to_status text NOT NULL,
    actor_id text NOT NULL,
    reason text,
    at timestamptz NOT NULL DEFAULT now()
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS support_attachments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_type text NOT NULL,
    parent_id text NOT NULL,
    object_key text NOT NULL,
    file_name text,
    mime_type text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS sla_policies (
    scope_key text PRIMARY KEY,
    target text NOT NULL,
    due_minutes integer NOT NULL
  )`))
}
