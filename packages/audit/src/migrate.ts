import type { Querier } from '@openprim/db'
import { sql } from 'drizzle-orm'
import type { AuditSchema } from './schema.js'

/** Creates the `audit_log` table if it doesn't exist. With Drizzle Kit, export `auditLog` from your schema file instead. */
export async function pushSchema<S extends AuditSchema>(db: Querier<S>): Promise<void> {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS audit_log (
    id uuid PRIMARY KEY,
    actor_id text,
    actor_type text,
    actor_label text,
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id text NOT NULL,
    metadata jsonb,
    ip text,
    tenant_id text,
    created_at timestamptz(3) NOT NULL
  )`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS audit_log_tenant_created_idx ON audit_log (tenant_id, created_at DESC)`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS audit_log_tenant_entity_idx ON audit_log (tenant_id, entity_type, entity_id)`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS audit_log_tenant_actor_idx ON audit_log (tenant_id, actor_id)`)
}
