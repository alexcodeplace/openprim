import { lt, lte, or, sql } from 'drizzle-orm'
import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import type { Querier, Schema } from './index.js'
import { createInTurn, isD1Client } from './locking.js'
import type { PortableQuerier } from './sqlite/d1.js'

export const rateLimits = pgTable('rate_limits', {
  /** The SHA-256 of the name and the key, because a key can be an email or an address. */
  id: text('id').primaryKey(),
  count: integer('count').notNull(),
  resetsAt: timestamp('resets_at', { withTimezone: true }).notNull(),
}, (table) => [index('rate_limits_resets_at_idx').on(table.resetsAt)])

export const rateLimitSchema = { rateLimits }

export const rateLimitCreationSql = (): readonly string[] => [
  'CREATE TABLE IF NOT EXISTS rate_limits (id text PRIMARY KEY, count integer NOT NULL, resets_at timestamptz NOT NULL)',
  'CREATE INDEX IF NOT EXISTS rate_limits_resets_at_idx ON rate_limits (resets_at)',
]

/** The table for D1, one statement each, for a migration file. `pushSchema` runs them for you. */
export const rateLimitD1Sql = (): readonly string[] => rateLimitCreationSql().map((statement) => statement.replace('timestamptz', 'text'))

/** Creates the table if it doesn't exist, on Postgres or D1. With Drizzle Kit, export `rateLimits` from your schema file instead. */
export async function pushSchema<S extends Schema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? rateLimitD1Sql().map((statement) => sql.raw(statement)) : rateLimitCreationSql().map((statement) => createInTurn(statement))
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}

/** The shape of Cloudflare's rate limiter, so that both fit wherever a package asks for one. */
export type RateLimit = {
  limit(attempt: { key: string }): Promise<{ success: boolean }>
}

export type RateLimitOptions = {
  /** What is counted, such as `sign-in`. Two limits with the same name count together. */
  name: string
  /** How many attempts each key has. */
  limit: number
  /** How long they last. The time starts with the first attempt. */
  seconds: number
}

/** One call in a hundred deletes what is over, so that the table stays small without a timer. */
const CLEANS = 0.01

/** Counts attempts in your Postgres or D1, together for all servers. */
export function dbRateLimit<S extends Schema>(client: PortableQuerier<S>, { name, limit, seconds }: RateLimitOptions): RateLimit {
  if (!name.trim()) throw new TypeError('the name of a limit must not be empty')
  if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('limit has to be a whole number of at least 1')
  if (!(seconds > 0)) throw new TypeError('seconds has to be more than 0')
  // The queries mean the same on Postgres and D1, so they are written once, with the types of PostgreSQL.
  const db = client as Querier<S>
  return {
    async limit({ key }) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([name, key])))
      const id = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
      const now = new Date()
      const over = lte(rateLimits.resetsAt, now)
      // One statement, so that attempts at the same moment are counted one after the other. When all are used up, it changes nothing.
      const counted = await db.insert(rateLimits).values({ id, count: 1, resetsAt: new Date(now.getTime() + seconds * 1000) }).onConflictDoUpdate({
        target: rateLimits.id,
        set: {
          count: sql`case when ${over} then 1 else ${rateLimits.count} + 1 end`,
          resetsAt: sql`case when ${over} then excluded.resets_at else ${rateLimits.resetsAt} end`,
        },
        setWhere: or(over, lt(rateLimits.count, limit)),
      }).returning({ id: rateLimits.id })
      if (Math.random() < CLEANS) await db.delete(rateLimits).where(over)
      return { success: counted.length > 0 }
    },
  }
}
