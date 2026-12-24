/** Idempotent DDL for locale and translation storage. */
import { sql } from 'drizzle-orm'
import type { Querier, Schema } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'

export const i18nContentMigrationSql = `
CREATE TABLE IF NOT EXISTS languages (
  code          text PRIMARY KEY,
  name_native   text,
  name_english  text,
  direction     text,
  search_config text,
  is_active     boolean NOT NULL,
  is_default    boolean NOT NULL DEFAULT false,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz(3) NOT NULL DEFAULT NOW(),
  updated_at    timestamptz(3) NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS languages_one_default_uq
  ON languages (is_default) WHERE is_default = true;
CREATE INDEX IF NOT EXISTS languages_active_sort_idx ON languages (is_active, sort_order);
CREATE TABLE IF NOT EXISTS translation_value (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type     text NOT NULL,
  entity_id       text NOT NULL,
  field_key       text NOT NULL,
  locale          text NOT NULL REFERENCES languages(code),
  value           text NOT NULL,
  source_hash     text NOT NULL DEFAULT '',
  manual_override boolean NOT NULL DEFAULT false,
  model_id        text,
  status          text NOT NULL DEFAULT 'OK',
  translated_at   timestamptz(3),
  created_at      timestamptz(3) NOT NULL DEFAULT NOW(),
  updated_at      timestamptz(3) NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS tv_entity_field_locale_uq
  ON translation_value (entity_type, entity_id, field_key, locale);
CREATE INDEX IF NOT EXISTS tv_entity_locale_idx
  ON translation_value (entity_type, entity_id, locale);
CREATE INDEX IF NOT EXISTS tv_locale_status_idx
  ON translation_value (locale, status);
CREATE INDEX IF NOT EXISTS tv_entity_field_locale_val_idx
  ON translation_value (entity_type, field_key, locale, value) WHERE length(value) <= 512;
`.trim()

/** The tables for D1, one statement each, for a migration file. `pushSchema` runs them for you. */
export function i18nContentD1Sql(): readonly string[] {
  return [
    `CREATE TABLE IF NOT EXISTS languages (
  code TEXT NOT NULL PRIMARY KEY,
  name_native TEXT,
  name_english TEXT,
  direction TEXT,
  search_config TEXT,
  is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
    'CREATE UNIQUE INDEX IF NOT EXISTS languages_one_default_uq ON languages (is_default) WHERE is_default = 1',
    'CREATE INDEX IF NOT EXISTS languages_active_sort_idx ON languages (is_active, sort_order)',
    `CREATE TABLE IF NOT EXISTS translation_value (
  id TEXT NOT NULL PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  field_key TEXT NOT NULL,
  locale TEXT NOT NULL REFERENCES languages(code),
  value TEXT NOT NULL,
  source_hash TEXT NOT NULL DEFAULT '',
  manual_override INTEGER NOT NULL DEFAULT 0 CHECK (manual_override IN (0, 1)),
  model_id TEXT,
  status TEXT NOT NULL DEFAULT 'OK',
  translated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
    'CREATE UNIQUE INDEX IF NOT EXISTS tv_entity_field_locale_uq ON translation_value (entity_type, entity_id, field_key, locale)',
    'CREATE INDEX IF NOT EXISTS tv_entity_locale_idx ON translation_value (entity_type, entity_id, locale)',
    'CREATE INDEX IF NOT EXISTS tv_locale_status_idx ON translation_value (locale, status)',
    'CREATE INDEX IF NOT EXISTS tv_entity_field_locale_val_idx ON translation_value (entity_type, field_key, locale, value) WHERE length(value) <= 512',
  ]
}

function migrationStatements(): string[] {
  return i18nContentMigrationSql
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean)
}

/** Creates the tables that don't exist yet, on Postgres or D1. */
export async function pushSchema<S extends Schema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? i18nContentD1Sql().map((statement) => sql.raw(statement)) : migrationStatements().map(createInTurn)
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}
