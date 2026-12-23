import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { hmacSign } from '@openprim/util/crypto'
import { and, eq, lt, sql } from 'drizzle-orm'
import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import type { OtpStore } from '../otp-email.js'

export const otpCodes = pgTable('auth_otp_codes', {
  /** The email address, trimmed and in lower case. */
  key: text('key').primaryKey(),
  codeHash: text('code_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  attempts: integer('attempts').notNull(),
}, (table) => [index('auth_otp_codes_expires_at_idx').on(table.expiresAt)])

export const otpSchema = { otpCodes }
export type OtpSchema = typeof otpSchema

const creationSql = (time: 'timestamptz' | 'text'): readonly string[] => [
  `CREATE TABLE IF NOT EXISTS auth_otp_codes (
  key text NOT NULL PRIMARY KEY,
  code_hash text NOT NULL,
  expires_at ${time} NOT NULL,
  attempts integer NOT NULL
)`,
  'CREATE INDEX IF NOT EXISTS auth_otp_codes_expires_at_idx ON auth_otp_codes (expires_at)',
]

/** The table for D1, one statement each, for a migration file. `pushSchema` runs them for you. */
export const otpD1Sql = (): readonly string[] => creationSql('text')

/** Creates the `auth_otp_codes` table if it doesn't exist, on Postgres or D1. With Drizzle Kit, export `otpCodes` from your schema file instead. */
export async function pushSchema<S extends OtpSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? otpD1Sql().map((statement) => sql.raw(statement)) : creationSql('timestamptz').map(createInTurn)
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}

const DAY_MS = 24 * 60 * 60 * 1000
const MIN_SECRET = 32
const SIGNED = 'hmac:'

/**
 * Keeps the codes of `createOtpEmail` in your database. A code that nobody used is deleted a day after it ended.
 *
 * `secret` goes into every hash, so the table alone does not give the codes away: at least 32 characters, the same on every server, and
 * kept outside the database. A new secret ends the codes that are still open.
 */
export function dbOtpStore<S extends Record<string, unknown>>(client: PortableQuerier<S>, { secret }: { secret: string }): Required<OtpStore> {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET) {
    throw new TypeError(`secret has to have at least ${MIN_SECRET} characters. This makes one: openssl rand -hex 32`)
  }
  // The queries mean the same on both databases, so they are written once, with the types of PostgreSQL.
  const db = client as Querier<S>
  const isCode = (key: string, codeHash: string) => and(eq(otpCodes.key, key), eq(otpCodes.codeHash, codeHash))
  return {
    // The address is part of it, so equal codes for two people look different.
    hashOtp: async (key, code) => SIGNED + await hmacSign(JSON.stringify(['openprim-otp', key, code]), secret),
    async get(key) {
      const [row] = await db.select().from(otpCodes).where(eq(otpCodes.key, key)).limit(1)
      return row ? { codeHash: row.codeHash, expiresAt: row.expiresAt.getTime(), attempts: row.attempts } : null
    },
    async set(key, { codeHash, expiresAt, attempts }) {
      if (!codeHash.startsWith(SIGNED)) throw new TypeError('this code was hashed without the secret: a store around dbOtpStore has to pass on hashOtp')
      const record = { codeHash, expiresAt: new Date(expiresAt), attempts }
      await db.insert(otpCodes).values({ key, ...record }).onConflictDoUpdate({ target: otpCodes.key, set: record })
      await db.delete(otpCodes).where(lt(otpCodes.expiresAt, new Date(Date.now() - DAY_MS)))
    },
    async chargeAttempt(key, codeHash, maxAttempts) {
      const charged = await db.update(otpCodes).set({ attempts: sql`${otpCodes.attempts} + 1` })
        .where(and(isCode(key, codeHash), lt(otpCodes.attempts, maxAttempts))).returning({ key: otpCodes.key })
      return charged.length > 0
    },
    async consume(key, codeHash) {
      return (await db.delete(otpCodes).where(isCode(key, codeHash)).returning({ key: otpCodes.key })).length > 0
    },
  }
}
