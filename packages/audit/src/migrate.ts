import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import type { AuditSchema } from './schema.js'

const indexes = [
  'CREATE INDEX IF NOT EXISTS audit_log_tenant_created_idx ON audit_log (tenant_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS audit_log_tenant_entity_idx ON audit_log (tenant_id, entity_type, entity_id)',
  'CREATE INDEX IF NOT EXISTS audit_log_tenant_actor_idx ON audit_log (tenant_id, actor_id)',
]

const postgresSql = [`CREATE TABLE IF NOT EXISTS audit_log (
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
)`, ...indexes]

/** The table for D1, one statement each, for a migration file. `pushSchema` runs them for you. */
export function auditD1Sql(): readonly string[] {
  return [`CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT NOT NULL PRIMARY KEY,
  actor_id TEXT,
  actor_type TEXT,
  actor_label TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata TEXT,
  ip TEXT,
  tenant_id TEXT,
  created_at TEXT NOT NULL
)`, ...indexes]
}

/** Creates the `audit_log` table if it doesn't exist, on Postgres or D1. With Drizzle Kit, export `auditLog` from your schema file instead. */
export async function pushSchema<S extends AuditSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? auditD1Sql().map((statement) => sql.raw(statement)) : postgresSql.map(createInTurn)
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}
