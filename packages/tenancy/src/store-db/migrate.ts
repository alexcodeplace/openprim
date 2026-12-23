import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { TenantSchema } from './schema.js'

/** Creates the two tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends TenantSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS tenancy_tenants (
    id text PRIMARY KEY,
    slug text NOT NULL CONSTRAINT tenancy_tenants_slug_uq UNIQUE,
    name text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    owner_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS tenancy_members (
    tenant_id text NOT NULL REFERENCES tenancy_tenants (id) ON DELETE CASCADE,
    user_id text NOT NULL,
    role_key text NOT NULL,
    status text NOT NULL,
    frozen_from text,
    CONSTRAINT tenancy_members_tenant_id_user_id_pk PRIMARY KEY (tenant_id, user_id)
  )`))
  await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS tenancy_members_user_idx ON tenancy_members (user_id)`))
}
