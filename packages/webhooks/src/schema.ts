import { sql } from 'drizzle-orm'
import { bigserial, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

const time = (name: string) => timestamp(name, { withTimezone: true })

export const webhooksEndpoints = pgTable('webhooks_endpoints', {
  id: uuid('id').primaryKey(),
  /** The customer or team that it belongs to. Null in an app without them, and for webhooks of the app itself. */
  tenantId: text('tenant_id'),
  name: text('name').notNull(),
  url: text('url').notNull(),
  events: jsonb('events').$type<readonly string[]>().notNull(),
  state: text('state').$type<'on' | 'off' | 'stopped'>().notNull(),
  /** It gets nothing that happened before. */
  since: time('since').notNull(),
  /** Its secret is made from this number and the secret of the app. */
  secretVersion: integer('secret_version').notNull().default(1),
  /** Null while its server accepts events. */
  failingSince: time('failing_since'),
  createdAt: time('created_at').notNull(),
}, (table) => [index('webhooks_endpoints_tenant_idx').on(table.tenantId, table.createdAt)])

export const webhooksDeliveries = pgTable('webhooks_deliveries', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  endpointId: uuid('endpoint_id').notNull().references(() => webhooksEndpoints.id, { onDelete: 'cascade' }),
  eventId: text('event_id').notNull(),
  event: text('event').notNull(),
  body: text('body').notNull(),
  state: text('state').$type<'waiting' | 'sending' | 'delivered' | 'failed'>().notNull(),
  attempts: integer('attempts').notNull().default(0),
  createdAt: time('created_at').notNull(),
  /** The next try. While it is `sending`, the time from which it counts as cut off. */
  nextAt: time('next_at').notNull(),
  triedAt: time('tried_at'),
  status: integer('status'),
  answer: text('answer'),
}, (table) => [
  uniqueIndex('webhooks_deliveries_event_idx').on(table.endpointId, table.eventId),
  // A webhook gets one event at a time.
  uniqueIndex('webhooks_deliveries_sending_idx').on(table.endpointId).where(sql`state = 'sending'`),
  index('webhooks_deliveries_due_idx').on(table.state, table.nextAt),
])

export const webhooksSchema = { webhooksEndpoints, webhooksDeliveries }
export type WebhooksSchema = typeof webhooksSchema

const creationSql = (type: { uuid: string; serial: string; json: string; time: string }): readonly string[] => [
  `CREATE TABLE IF NOT EXISTS webhooks_endpoints (
  id ${type.uuid} NOT NULL PRIMARY KEY,
  tenant_id text,
  name text NOT NULL,
  url text NOT NULL,
  events ${type.json} NOT NULL,
  state text NOT NULL,
  since ${type.time} NOT NULL,
  secret_version integer NOT NULL DEFAULT 1,
  failing_since ${type.time},
  created_at ${type.time} NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS webhooks_deliveries (
  id ${type.serial},
  endpoint_id ${type.uuid} NOT NULL REFERENCES webhooks_endpoints(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  event text NOT NULL,
  body text NOT NULL,
  state text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at ${type.time} NOT NULL,
  next_at ${type.time} NOT NULL,
  tried_at ${type.time},
  status integer,
  answer text
)`,
  'CREATE INDEX IF NOT EXISTS webhooks_endpoints_tenant_idx ON webhooks_endpoints (tenant_id, created_at)',
  'CREATE UNIQUE INDEX IF NOT EXISTS webhooks_deliveries_event_idx ON webhooks_deliveries (endpoint_id, event_id)',
  "CREATE UNIQUE INDEX IF NOT EXISTS webhooks_deliveries_sending_idx ON webhooks_deliveries (endpoint_id) WHERE state = 'sending'",
  'CREATE INDEX IF NOT EXISTS webhooks_deliveries_due_idx ON webhooks_deliveries (state, next_at)',
]

export const webhooksPostgresSql = () => creationSql({ uuid: 'uuid', serial: 'bigserial PRIMARY KEY', json: 'jsonb', time: 'timestamptz' })

/** The tables for D1, one statement each, for a migration file. `pushSchema` runs them for you. */
export const webhooksD1Sql = (): readonly string[] => creationSql({ uuid: 'text', serial: 'integer PRIMARY KEY AUTOINCREMENT', json: 'text', time: 'text' })
