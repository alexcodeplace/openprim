import { index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import { tenants } from '../store-db/schema.js'

const time = (name: string) => timestamp(name, { withTimezone: true })

export const invitations = pgTable('tenancy_invitations', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  /** In small letters. */
  email: text('email').notNull(),
  roleKey: text('role_key').notNull(),
  /** The user who invited them. */
  invitedBy: text('invited_by').notNull(),
  /** The member whose rights it rests on: who invited, or who sent it again or changed it last. Null when the app itself did. */
  vouchedBy: text('vouched_by'),
  createdAt: time('created_at').notNull(),
  expiresAt: time('expires_at').notNull(),
  /** Of the link in the last email. Null before the first one. The link itself is nowhere. */
  secretHash: text('secret_hash'),
  /** Null as long as an email has to go out. */
  sentAt: time('sent_at'),
  /** While one server sends the email, no other one does. */
  claimedUntil: time('claimed_until'),
  tries: integer('tries').notNull().default(0),
  nextTryAt: time('next_try_at').notNull(),
}, (table) => [
  uniqueIndex('tenancy_invitations_email_uq').on(table.tenantId, table.email),
  uniqueIndex('tenancy_invitations_secret_uq').on(table.secretHash),
  index('tenancy_invitations_due_idx').on(table.nextTryAt),
])

export const invitationsSchema = { invitations }
export type InvitationsSchema = typeof invitationsSchema

const creationSql = (at: 'timestamptz' | 'text'): readonly string[] => [
  `CREATE TABLE IF NOT EXISTS tenancy_invitations (
    id text PRIMARY KEY,
    tenant_id text NOT NULL REFERENCES tenancy_tenants (id) ON DELETE CASCADE,
    email text NOT NULL,
    role_key text NOT NULL,
    invited_by text NOT NULL,
    vouched_by text,
    created_at ${at} NOT NULL,
    expires_at ${at} NOT NULL,
    secret_hash text,
    sent_at ${at},
    claimed_until ${at},
    tries integer NOT NULL DEFAULT 0,
    next_try_at ${at} NOT NULL
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS tenancy_invitations_email_uq ON tenancy_invitations (tenant_id, email)',
  'CREATE UNIQUE INDEX IF NOT EXISTS tenancy_invitations_secret_uq ON tenancy_invitations (secret_hash)',
  'CREATE INDEX IF NOT EXISTS tenancy_invitations_due_idx ON tenancy_invitations (next_try_at)',
]

export const invitationsCreationSql = () => creationSql('timestamptz')

/** The table for D1, one statement each, for a migration file. It needs the tables of `tenantsD1Sql`. `pushSchema` runs them for you. */
export const invitationsD1Sql = () => creationSql('text')
