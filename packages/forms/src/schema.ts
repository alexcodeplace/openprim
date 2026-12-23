import { desc } from 'drizzle-orm'
import { boolean, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import type { CleanSubmission, StoredSubmission } from './types.js'

export const formSubmissions = pgTable(
  'form_submissions',
  {
    id: uuid('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
    formId: text('form_id').notNull(),
    data: jsonb('data').$type<CleanSubmission>().notNull(),
    meta: jsonb('meta').$type<NonNullable<StoredSubmission['meta']>>(),
    spam: boolean('spam').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [index('form_submissions_form_created_id_idx').on(t.formId, desc(t.createdAt), desc(t.id))],
)

export const formsSchema = { formSubmissions }
export type FormsSchema = typeof formsSchema
/** A PostgreSQL client or transaction, or a D1 client. */
export type FormsDb = PortableQuerier<FormsSchema>

/**
 * Pure DDL helper — returns CREATE TABLE + index SQL the host applies once (per-statement-split
 * on neon-http). Column names + types match the drizzle table above exactly.
 */
export function formsTableSql(table = 'form_submissions'): string {
  return `
CREATE TABLE IF NOT EXISTS ${table} (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id text NOT NULL,
  data jsonb NOT NULL,
  meta jsonb,
  spam boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS form_submissions_form_created_id_idx ON ${table} (form_id, created_at DESC, id DESC);
`.trim()
}

/** The same table for D1, one statement each. Run them with `batch`, or put them in a migration file. */
export function formsD1Sql(): readonly string[] {
  return [
    `CREATE TABLE IF NOT EXISTS form_submissions (
  id TEXT NOT NULL PRIMARY KEY,
  form_id TEXT NOT NULL,
  data TEXT NOT NULL,
  meta TEXT,
  spam INTEGER NOT NULL DEFAULT 0 CHECK (spam IN (0, 1)),
  created_at TEXT NOT NULL
)`,
    'CREATE INDEX IF NOT EXISTS form_submissions_form_created_id_idx ON form_submissions (form_id, created_at DESC, id DESC)',
  ]
}
