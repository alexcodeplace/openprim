import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { TriadSchema } from '../rbac-triad.js'

/** Creates the three tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends TriadSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS tenancy_roles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    is_system_role boolean NOT NULL DEFAULT false
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS tenancy_permissions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    key text NOT NULL CONSTRAINT tenancy_permissions_key_unique UNIQUE
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS tenancy_role_permissions (
    role_id uuid NOT NULL CONSTRAINT tenancy_role_permissions_role_id_tenancy_roles_id_fk REFERENCES tenancy_roles (id) ON DELETE CASCADE,
    permission_id uuid NOT NULL CONSTRAINT tenancy_role_permissions_permission_id_tenancy_permissions_id_fk REFERENCES tenancy_permissions (id) ON DELETE CASCADE,
    CONSTRAINT tenancy_role_permissions_role_id_permission_id_pk PRIMARY KEY (role_id, permission_id)
  )`))
}
