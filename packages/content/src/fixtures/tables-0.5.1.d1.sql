CREATE TABLE IF NOT EXISTS content_entries (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft', published_at TEXT, author TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), visibility TEXT NOT NULL DEFAULT 'public', parent_id TEXT, menu_order INTEGER NOT NULL DEFAULT 0, template_key TEXT, excerpt TEXT NOT NULL DEFAULT '', featured_media TEXT, comment_status TEXT NOT NULL DEFAULT 'open', ping_status TEXT NOT NULL DEFAULT 'open', sticky INTEGER NOT NULL DEFAULT false, format TEXT, deleted_at TEXT, last_edited_by TEXT NOT NULL DEFAULT '', type_definition_revision INTEGER NOT NULL DEFAULT 1, status_definition_revision INTEGER NOT NULL DEFAULT 1, host_session_id TEXT);
CREATE TABLE IF NOT EXISTS content_terms (
  id TEXT PRIMARY KEY, taxonomy TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL,
  parent_id TEXT REFERENCES content_terms(id) ON DELETE RESTRICT, depth INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), host_session_id TEXT);
CREATE TABLE IF NOT EXISTS content_entry_terms (
  entry_id TEXT NOT NULL REFERENCES content_entries(id) ON DELETE CASCADE,
  term_id TEXT NOT NULL REFERENCES content_terms(id) ON DELETE CASCADE, PRIMARY KEY (entry_id, term_id));
CREATE TABLE IF NOT EXISTS content_revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  entry_id TEXT NOT NULL REFERENCES content_entries(id) ON DELETE CASCADE, title TEXT NOT NULL, body TEXT NOT NULL, slug TEXT NOT NULL,
  type TEXT NOT NULL, editor TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), term_ids TEXT NOT NULL DEFAULT '[]', snapshot TEXT, host_session_id TEXT);
CREATE TABLE IF NOT EXISTS content_type_definitions (
  key TEXT PRIMARY KEY, origin TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0), active INTEGER NOT NULL DEFAULT true,
  current_revision INTEGER NOT NULL DEFAULT 1 CHECK (current_revision > 0), canonical_hash TEXT NOT NULL, definition TEXT NOT NULL,
  shadowed_db_version INTEGER, host_session_id TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS content_status_definitions (
  key TEXT PRIMARY KEY, origin TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0), active INTEGER NOT NULL DEFAULT true,
  current_revision INTEGER NOT NULL DEFAULT 1 CHECK (current_revision > 0), canonical_hash TEXT NOT NULL, definition TEXT NOT NULL,
  shadowed_db_version INTEGER, host_session_id TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS content_definition_versions (
  definition_kind TEXT NOT NULL, definition_key TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0), canonical_hash TEXT NOT NULL,
  definition TEXT NOT NULL, origin TEXT NOT NULL, host_session_id TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (definition_kind, definition_key, revision));
CREATE TABLE IF NOT EXISTS content_password_credentials (
  entry_id TEXT PRIMARY KEY REFERENCES content_entries(id) ON DELETE CASCADE,
  credential_version TEXT NOT NULL, credential TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS content_lifecycle_journal (
  id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, entry_id TEXT, definition_kind TEXT, definition_key TEXT,
  definition_revision INTEGER, state TEXT NOT NULL, payload TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS content_import_journal (
  import_id TEXT PRIMARY KEY, host_session_id TEXT NOT NULL UNIQUE, manifest_hash TEXT NOT NULL, plan_hash TEXT NOT NULL, state TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0), next_section TEXT, next_offset INTEGER, high_water_mark TEXT, payload TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS content_tombstones (
  id TEXT PRIMARY KEY, entry_id TEXT NOT NULL, operation_id TEXT NOT NULL, type_key TEXT NOT NULL, type_definition_revision INTEGER NOT NULL,
  status_key TEXT NOT NULL, status_definition_revision INTEGER NOT NULL, snapshot TEXT NOT NULL, deleted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), UNIQUE (operation_id, entry_id));
CREATE TABLE IF NOT EXISTS content_migration_checkpoints (
  migration_id TEXT NOT NULL, adapter TEXT NOT NULL, phase TEXT NOT NULL, batch_ordinal INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0,
  last_key TEXT, source_count INTEGER NOT NULL, target_count INTEGER, source_hash TEXT NOT NULL, target_hash TEXT, high_water_mark TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), PRIMARY KEY (migration_id, adapter, phase, batch_ordinal));
CREATE TABLE IF NOT EXISTS content_migration_write_journal (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, migration_id TEXT NOT NULL, operation TEXT NOT NULL, entry_id TEXT NOT NULL,
  before_value TEXT, after_value TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE UNIQUE INDEX IF NOT EXISTS content_entries_type_slug_uq ON content_entries (type, slug);
CREATE INDEX IF NOT EXISTS content_entries_type_status_pub_idx ON content_entries (type, status, published_at DESC);
CREATE INDEX IF NOT EXISTS content_entries_type_status_vis_pub_idx ON content_entries (type, status, visibility, published_at DESC);
CREATE INDEX IF NOT EXISTS content_entries_parent_order_idx ON content_entries (type, parent_id, menu_order, id);
CREATE INDEX IF NOT EXISTS content_entries_deleted_idx ON content_entries (deleted_at);
CREATE INDEX IF NOT EXISTS content_entries_type_definition_idx ON content_entries (type, type_definition_revision);
CREATE INDEX IF NOT EXISTS content_entries_status_definition_idx ON content_entries (status, status_definition_revision);
CREATE UNIQUE INDEX IF NOT EXISTS content_terms_sibling_slug_uq ON content_terms (taxonomy, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'), slug);
CREATE INDEX IF NOT EXISTS content_terms_taxonomy_parent_idx ON content_terms (taxonomy, parent_id);
CREATE INDEX IF NOT EXISTS content_entry_terms_term_idx ON content_entry_terms (term_id);
CREATE INDEX IF NOT EXISTS content_revisions_entry_seq_idx ON content_revisions (entry_id, seq DESC);
CREATE INDEX IF NOT EXISTS content_type_definitions_active_idx ON content_type_definitions (active, key);
CREATE INDEX IF NOT EXISTS content_status_definitions_active_idx ON content_status_definitions (active, key);
CREATE INDEX IF NOT EXISTS content_definition_versions_hash_idx ON content_definition_versions (canonical_hash);
CREATE INDEX IF NOT EXISTS content_password_credentials_version_idx ON content_password_credentials (credential_version);
CREATE INDEX IF NOT EXISTS content_lifecycle_journal_entry_idx ON content_lifecycle_journal (entry_id, created_at);
CREATE INDEX IF NOT EXISTS content_tombstones_entry_idx ON content_tombstones (entry_id, deleted_at);
CREATE INDEX IF NOT EXISTS content_migration_write_journal_migration_seq_idx ON content_migration_write_journal (migration_id, seq);
