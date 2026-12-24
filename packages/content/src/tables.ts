import { createInTurn, isD1Client } from '@openprim/db/locking'
import { isD1BatchError } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import type { ContentDb } from './query.js'
import { readRows, type ContentSqlReader } from './rows.js'
import type { ContentMigrationAdapter } from './schema.js'

type Kind = 'id' | 'text' | 'int' | 'flag' | 'json' | 'time' | 'now'

const TYPES: Record<ContentMigrationAdapter, Record<Kind, string>> = {
  postgres: { id: 'uuid', text: 'text', int: 'integer', flag: 'boolean', json: 'jsonb', time: 'timestamptz(3)', now: 'timestamptz(3) NOT NULL DEFAULT NOW()' },
  d1: { id: 'TEXT', text: 'TEXT', int: 'INTEGER', flag: 'INTEGER', json: 'TEXT', time: 'TEXT', now: "TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))" },
}

/** Columns that a table of an earlier version may not have. */
const ADDED: Record<string, readonly (readonly [name: string, kind: Kind, rest?: string])[]> = {
  content_entries: [
    ['visibility', 'text', "NOT NULL DEFAULT 'public'"],
    ['parent_id', 'id'],
    ['menu_order', 'int', 'NOT NULL DEFAULT 0'],
    ['template_key', 'text'],
    ['excerpt', 'text', "NOT NULL DEFAULT ''"],
    ['featured_media', 'json'],
    ['comment_status', 'text', "NOT NULL DEFAULT 'open'"],
    ['ping_status', 'text', "NOT NULL DEFAULT 'open'"],
    ['sticky', 'flag', 'NOT NULL DEFAULT false'],
    ['format', 'text'],
    ['deleted_at', 'time'],
    ['last_edited_by', 'text', "NOT NULL DEFAULT ''"],
    ['type_definition_revision', 'int', 'NOT NULL DEFAULT 1'],
    ['status_definition_revision', 'int', 'NOT NULL DEFAULT 1'],
    ['host_session_id', 'text'],
  ],
  content_revisions: [['term_ids', 'json', "NOT NULL DEFAULT '[]'"], ['snapshot', 'json'], ['host_session_id', 'text']],
  content_terms: [['host_session_id', 'text']],
}

/** The tables and indexes, one statement each, for a migration file of yours. `pushSchema` runs them for you. */
export function contentMigrationSql(adapter: ContentMigrationAdapter): readonly string[] {
  const { id, text, int, flag, json, time, now } = TYPES[adapter]
  const added = (table: string) => ADDED[table]!.map(([name, kind, rest = '']) => `${name} ${TYPES[adapter][kind]} ${rest}`.trimEnd()).join(', ')
  const ownId = adapter === 'postgres' ? 'uuid PRIMARY KEY DEFAULT gen_random_uuid()' : 'TEXT PRIMARY KEY'
  const counter = adapter === 'postgres' ? 'bigserial PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'
  const definitions = (table: string) => `CREATE TABLE IF NOT EXISTS ${table} (
    key ${text} PRIMARY KEY, origin ${text} NOT NULL, version ${int} NOT NULL DEFAULT 1 CHECK (version > 0), active ${flag} NOT NULL DEFAULT true,
    current_revision ${int} NOT NULL DEFAULT 1 CHECK (current_revision > 0), canonical_hash ${text} NOT NULL, definition ${json} NOT NULL,
    shadowed_db_version ${int}, host_session_id ${text}, created_at ${now}, updated_at ${now})`
  return [
    `CREATE TABLE IF NOT EXISTS content_entries (
      id ${ownId}, slug ${text} NOT NULL, type ${text} NOT NULL, title ${text} NOT NULL, body ${text} NOT NULL DEFAULT '',
      status ${text} NOT NULL DEFAULT 'draft', published_at ${time}, author ${text} NOT NULL, created_at ${now}, updated_at ${now}, ${added('content_entries')})`,
    `CREATE TABLE IF NOT EXISTS content_terms (
      id ${ownId}, taxonomy ${text} NOT NULL, slug ${text} NOT NULL, name ${text} NOT NULL,
      parent_id ${id} REFERENCES content_terms(id) ON DELETE RESTRICT, depth ${int} NOT NULL DEFAULT 0, created_at ${now}, ${added('content_terms')})`,
    `CREATE TABLE IF NOT EXISTS content_entry_terms (
      entry_id ${id} NOT NULL REFERENCES content_entries(id) ON DELETE CASCADE,
      term_id ${id} NOT NULL REFERENCES content_terms(id) ON DELETE CASCADE, PRIMARY KEY (entry_id, term_id))`,
    `CREATE TABLE IF NOT EXISTS content_revisions (
      ${adapter === 'postgres' ? `id ${ownId}, seq bigserial NOT NULL` : 'seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE'},
      entry_id ${id} NOT NULL REFERENCES content_entries(id) ON DELETE CASCADE, title ${text} NOT NULL, body ${text} NOT NULL, slug ${text} NOT NULL,
      type ${text} NOT NULL, editor ${text} NOT NULL, created_at ${now}, ${added('content_revisions')})`,
    definitions('content_type_definitions'),
    definitions('content_status_definitions'),
    `CREATE TABLE IF NOT EXISTS content_definition_versions (
      definition_kind ${text} NOT NULL, definition_key ${text} NOT NULL, revision ${int} NOT NULL CHECK (revision > 0), canonical_hash ${text} NOT NULL,
      definition ${json} NOT NULL, origin ${text} NOT NULL, host_session_id ${text}, created_at ${now},
      PRIMARY KEY (definition_kind, definition_key, revision))`,
    `CREATE TABLE IF NOT EXISTS content_password_credentials (
      entry_id ${id} PRIMARY KEY REFERENCES content_entries(id) ON DELETE CASCADE,
      credential_version ${text} NOT NULL, credential ${text} NOT NULL, created_at ${now}, updated_at ${now})`,
    `CREATE TABLE IF NOT EXISTS content_lifecycle_journal (
      id ${ownId}, operation_id ${text} NOT NULL UNIQUE, kind ${text} NOT NULL, entry_id ${id}, definition_kind ${text}, definition_key ${text},
      definition_revision ${int}, state ${text} NOT NULL, payload ${json}, created_at ${now}, updated_at ${now})`,
    `CREATE TABLE IF NOT EXISTS content_import_journal (
      import_id ${ownId}, host_session_id ${text} NOT NULL UNIQUE, manifest_hash ${text} NOT NULL, plan_hash ${text} NOT NULL, state ${text} NOT NULL,
      version ${int} NOT NULL DEFAULT 0 CHECK (version >= 0), next_section ${text}, next_offset ${int}, high_water_mark ${text}, payload ${json},
      created_at ${now}, updated_at ${now})`,
    `CREATE TABLE IF NOT EXISTS content_tombstones (
      id ${ownId}, entry_id ${id} NOT NULL, operation_id ${text} NOT NULL, type_key ${text} NOT NULL, type_definition_revision ${int} NOT NULL,
      status_key ${text} NOT NULL, status_definition_revision ${int} NOT NULL, snapshot ${json} NOT NULL, deleted_at ${now}, UNIQUE (operation_id, entry_id))`,
    `CREATE TABLE IF NOT EXISTS content_migration_checkpoints (
      migration_id ${text} NOT NULL, adapter ${text} NOT NULL, phase ${text} NOT NULL, batch_ordinal ${int} NOT NULL DEFAULT 0, version ${int} NOT NULL DEFAULT 0,
      last_key ${text}, source_count ${int} NOT NULL, target_count ${int}, source_hash ${text} NOT NULL, target_hash ${text}, high_water_mark ${text},
      created_at ${now}, updated_at ${now}, PRIMARY KEY (migration_id, adapter, phase, batch_ordinal))`,
    `CREATE TABLE IF NOT EXISTS content_migration_write_journal (
      seq ${counter}, migration_id ${text} NOT NULL, operation ${text} NOT NULL, entry_id ${text} NOT NULL,
      before_value ${json}, after_value ${json}, created_at ${now})`,
    ...INDEXES,
  ]
}

const INDEXES = [
  'CREATE UNIQUE INDEX IF NOT EXISTS content_entries_type_slug_uq ON content_entries (type, slug)',
  'CREATE INDEX IF NOT EXISTS content_entries_type_status_pub_idx ON content_entries (type, status, published_at DESC)',
  'CREATE INDEX IF NOT EXISTS content_entries_type_status_vis_pub_idx ON content_entries (type, status, visibility, published_at DESC)',
  'CREATE INDEX IF NOT EXISTS content_entries_parent_order_idx ON content_entries (type, parent_id, menu_order, id)',
  'CREATE INDEX IF NOT EXISTS content_entries_deleted_idx ON content_entries (deleted_at)',
  'CREATE INDEX IF NOT EXISTS content_entries_type_definition_idx ON content_entries (type, type_definition_revision)',
  'CREATE INDEX IF NOT EXISTS content_entries_status_definition_idx ON content_entries (status, status_definition_revision)',
  "CREATE UNIQUE INDEX IF NOT EXISTS content_terms_sibling_slug_uq ON content_terms (taxonomy, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'), slug)",
  'CREATE INDEX IF NOT EXISTS content_terms_taxonomy_parent_idx ON content_terms (taxonomy, parent_id)',
  'CREATE INDEX IF NOT EXISTS content_entry_terms_term_idx ON content_entry_terms (term_id)',
  'CREATE INDEX IF NOT EXISTS content_revisions_entry_seq_idx ON content_revisions (entry_id, seq DESC)',
  'CREATE INDEX IF NOT EXISTS content_type_definitions_active_idx ON content_type_definitions (active, key)',
  'CREATE INDEX IF NOT EXISTS content_status_definitions_active_idx ON content_status_definitions (active, key)',
  'CREATE INDEX IF NOT EXISTS content_definition_versions_hash_idx ON content_definition_versions (canonical_hash)',
  'CREATE INDEX IF NOT EXISTS content_password_credentials_version_idx ON content_password_credentials (credential_version)',
  'CREATE INDEX IF NOT EXISTS content_lifecycle_journal_entry_idx ON content_lifecycle_journal (entry_id, created_at)',
  'CREATE INDEX IF NOT EXISTS content_tombstones_entry_idx ON content_tombstones (entry_id, deleted_at)',
  'CREATE INDEX IF NOT EXISTS content_migration_write_journal_migration_seq_idx ON content_migration_write_journal (migration_id, seq)',
] as const

/**
 * Creates the tables if they don't exist, on Postgres or D1, and adds the columns that a table of an earlier version doesn't have.
 * With Drizzle Kit, export `contentSchema` from your schema file instead.
 */
export async function pushSchema(db: ContentDb): Promise<void> {
  const adapter = isD1Client(db) ? 'd1' : 'postgres'
  const any: ContentSqlReader = db
  const run = async (statement: string) => { await any.execute(adapter === 'd1' ? sql.raw(statement) : createInTurn(statement)) }
  /** The column together with what has to be in it, so that a stop in between leaves nothing half done. */
  const add = async (column: string, fill: readonly string[]) => {
    if (!isD1Client(db)) return run([column, ...fill].join('; '))
    try {
      await db.batch([db.prepare(sql.raw(column)), ...fill.map((statement) => db.prepare(sql.raw(statement)))])
    } catch (error) {
      // Another server was faster.
      if (!isD1BatchError(error) || !/duplicate column name/i.test(error.detail)) throw error
    }
  }
  for (const [table, columns] of Object.entries(ADDED)) {
    const present = await readRows<{ name: string }>(db, sql.raw(adapter === 'd1' ? `PRAGMA table_info(${table})`
      : `SELECT attname AS name FROM pg_attribute WHERE attrelid = to_regclass('${table}') AND attnum > 0 AND NOT attisdropped`))
    if (present.length === 0) continue // a table that is not there yet gets all of them
    for (const [name, kind, rest = ''] of columns) {
      if (present.some((column) => column.name === name)) continue
      await add(`ALTER TABLE ${table} ADD COLUMN ${adapter === 'postgres' ? 'IF NOT EXISTS ' : ''}${name} ${TYPES[adapter][kind]} ${rest}`.trimEnd(),
        name === 'last_edited_by' ? ["UPDATE content_entries SET last_edited_by = author WHERE last_edited_by = ''"] : [])
    }
  }
  for (const statement of contentMigrationSql(adapter)) await run(statement)
}
