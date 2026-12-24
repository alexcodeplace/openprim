import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sha256 } from '@openprim/util/crypto'
import { generateOpaqueToken } from '@openprim/util/tokens'
import { and, eq, gt, sql } from 'drizzle-orm'
import { pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'

/** One link per user and purpose. It keeps a hash, so nobody who reads the table can use a link. */
export const authLinks = pgTable('auth_links', {
  userId: text('user_id').notNull(),
  purpose: text('purpose').notNull(),
  secretHash: text('secret_hash').notNull().unique('auth_links_secret_hash_uq'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (table) => [primaryKey({ columns: [table.userId, table.purpose] })])

export const linksSchema = { authLinks }
export type LinksSchema = typeof linksSchema

const creationSql = (time: 'timestamptz' | 'text') => `CREATE TABLE IF NOT EXISTS auth_links (
  user_id text NOT NULL,
  purpose text NOT NULL,
  secret_hash text NOT NULL CONSTRAINT auth_links_secret_hash_uq UNIQUE,
  expires_at ${time} NOT NULL,
  CONSTRAINT auth_links_user_id_purpose_pk PRIMARY KEY (user_id, purpose)
)`

/** The table for D1, one statement each, for a migration file. `pushSchema` runs them for you. */
export const linksD1Sql = (): readonly string[] => [creationSql('text')]

/** Creates the `auth_links` table if it doesn't exist, on Postgres or D1. With Drizzle Kit, export `authLinks` from your schema file instead. */
export async function pushSchema<S extends LinksSchema>(db: PortableQuerier<S>): Promise<void> {
  await (db as Querier<S>).execute(isD1Client(db) ? sql.raw(creationSql('text')) : createInTurn(creationSql('timestamptz')))
}

/** Your database, or a transaction of it, so that the link counts as used only when your own change is saved. */
export type LinksDb<S extends Record<string, unknown> = LinksSchema> = PortableQuerier<S>

export type Links<S extends Record<string, unknown> = LinksSchema> = {
  /** Makes a link and gives you its secret, for the address in the email. An earlier link of this user for this purpose ends. */
  issue(db: LinksDb<S>, link: { purpose: string; userId: string; minutes: number }): Promise<string>
  /** Uses the link up and says whose it was. Null when it was used before, is too old, or never existed. */
  use(db: LinksDb<S>, link: { purpose: string; secret: string | null | undefined }): Promise<string | null>
  /** Whether `use` would work now, for the page that asks for the new password. It changes nothing. */
  works(link: { purpose: string; secret: string | null | undefined }): Promise<boolean>
  /** Ends every link of this user, for example in `endTokens` of your engine. */
  end(db: LinksDb<S>, userId: string): Promise<void>
}

/** Links that work once, for an invite, a new password or a confirmed address. The email and the page stay yours. */
export function dbLinks<S extends Record<string, unknown>>(client: LinksDb<S>): Links<S> {
  // The queries mean the same on both databases, so they are written once, with the types of PostgreSQL.
  const on = (db: LinksDb<S>) => db as Querier<S>
  const valid = async (purpose: string, secret: string) =>
    and(eq(authLinks.purpose, purpose), eq(authLinks.secretHash, await sha256(secret)), gt(authLinks.expiresAt, new Date()))

  return {
    async issue(db, { purpose, userId, minutes }) {
      if (!purpose || !userId) throw new TypeError('purpose and userId must not be empty')
      if (!Number.isFinite(minutes) || minutes <= 0) throw new RangeError('minutes must be a positive number')
      const secret = generateOpaqueToken()
      const fresh = { secretHash: await sha256(secret), expiresAt: new Date(Date.now() + minutes * 60_000) }
      await on(db).insert(authLinks).values({ userId, purpose, ...fresh })
        .onConflictDoUpdate({ target: [authLinks.userId, authLinks.purpose], set: fresh })
      return secret
    },
    async use(db, { purpose, secret }) {
      if (typeof secret !== 'string' || !secret) return null
      // One statement, so that two clicks at the same moment count once.
      const [used] = await on(db).delete(authLinks).where(await valid(purpose, secret)).returning({ userId: authLinks.userId })
      return used?.userId ?? null
    },
    async works({ purpose, secret }) {
      if (typeof secret !== 'string' || !secret) return false
      const found = await on(client).select({ userId: authLinks.userId }).from(authLinks).where(await valid(purpose, secret)).limit(1)
      return found.length > 0
    },
    async end(db, userId) {
      await on(db).delete(authLinks).where(eq(authLinks.userId, userId))
    },
  }
}
