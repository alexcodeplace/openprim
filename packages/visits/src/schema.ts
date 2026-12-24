import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import { integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core'

export type VisitKind = 'page' | 'source' | 'search'

export const visitsDays = pgTable('visits_days', {
  /** Such as `2026-12-24`, in the time zone of the site. */
  day: text('day').primaryKey(),
  views: integer('views').notNull(),
  visits: integer('visits').notNull(),
  /** How many rows of the other table this day asked for. On D1 it decides how many of them are written. */
  details: integer('details').notNull(),
})

export const visitsCounts = pgTable('visits_counts', {
  kind: text('kind').$type<VisitKind>().notNull(),
  day: text('day').notNull(),
  /** A path, where people came from, or the words of a search that found nothing. */
  name: text('name').notNull(),
  amount: integer('amount').notNull(),
}, (table) => [primaryKey({ columns: [table.kind, table.day, table.name] })])

export const visitsSchema = { visitsDays, visitsCounts }
export type VisitsSchema = typeof visitsSchema

/** A PostgreSQL client or transaction, or a D1 client. */
export type VisitsDb = PortableQuerier<VisitsSchema>

/** The queries mean the same on both databases, so they are written once, with the types of PostgreSQL. */
export const on = (db: VisitsDb) => db as Querier<VisitsSchema>

const tables = [
  `CREATE TABLE IF NOT EXISTS visits_days (
  day text NOT NULL PRIMARY KEY,
  views integer NOT NULL,
  visits integer NOT NULL,
  details integer NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS visits_counts (
  kind text NOT NULL,
  day text NOT NULL,
  name text NOT NULL,
  amount integer NOT NULL,
  CONSTRAINT visits_counts_kind_day_name_pk PRIMARY KEY (kind, day, name)
)`,
]

/**
 * The tables for D1, one statement each, for a migration file. `pushSchema` runs them for you. D1 bills an index as one more written row,
 * and WITHOUT ROWID the key needs none.
 */
export const visitsD1Sql = (): readonly string[] => tables.map((table) => `${table} WITHOUT ROWID`)

/** Creates the two tables if they don't exist, on Postgres or D1. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends VisitsSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? visitsD1Sql().map((statement) => sql.raw(statement)) : tables.map((table) => createInTurn(table))
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}
