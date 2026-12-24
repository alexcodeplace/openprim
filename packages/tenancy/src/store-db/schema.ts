import { index, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'
import type { MembershipStatus, TenantStatus } from '../index.js'

export const tenants = pgTable('tenancy_tenants', {
  // Text, so that an ID from an address that is no UUID finds nothing instead of failing.
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  slug: text('slug').notNull().unique('tenancy_tenants_slug_uq'),
  name: text('name').notNull(),
  status: text('status').$type<TenantStatus>().notNull().default('active'),
  ownerId: text('owner_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const members = pgTable('tenancy_members', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  roleKey: text('role_key').notNull(),
  status: text('status').$type<MembershipStatus>().notNull(),
  /** The status that a frozen member gets back. */
  frozenFrom: text('frozen_from').$type<Exclude<MembershipStatus, 'frozen'>>(),
}, (table) => [
  primaryKey({ columns: [table.tenantId, table.userId] }),
  index('tenancy_members_user_idx').on(table.userId),
])

export const tenantSchema = { tenants, members }
export type TenantSchema = typeof tenantSchema

const creationSql = (createdAt: string): readonly string[] => [
  `CREATE TABLE IF NOT EXISTS tenancy_tenants (
    id text PRIMARY KEY,
    slug text NOT NULL CONSTRAINT tenancy_tenants_slug_uq UNIQUE,
    name text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    owner_id text NOT NULL,
    created_at ${createdAt}
  )`,
  `CREATE TABLE IF NOT EXISTS tenancy_members (
    tenant_id text NOT NULL REFERENCES tenancy_tenants (id) ON DELETE CASCADE,
    user_id text NOT NULL,
    role_key text NOT NULL,
    status text NOT NULL,
    frozen_from text,
    CONSTRAINT tenancy_members_tenant_id_user_id_pk PRIMARY KEY (tenant_id, user_id)
  )`,
  'CREATE INDEX IF NOT EXISTS tenancy_members_user_idx ON tenancy_members (user_id)',
]

export const tenantsCreationSql = () => creationSql('timestamptz NOT NULL DEFAULT now()')

/** The tables for D1, one statement each, for a migration file. `pushSchema` runs them for you. */
export const tenantsD1Sql = () => creationSql("text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))")
