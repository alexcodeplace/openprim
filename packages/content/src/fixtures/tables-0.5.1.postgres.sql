CREATE TABLE IF NOT EXISTS content_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text NOT NULL, type text NOT NULL, title text NOT NULL, body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft', published_at timestamptz(3), author text NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW(), visibility text NOT NULL DEFAULT 'public', parent_id uuid, menu_order integer NOT NULL DEFAULT 0, template_key text, excerpt text NOT NULL DEFAULT '', featured_media jsonb, comment_status text NOT NULL DEFAULT 'open', ping_status text NOT NULL DEFAULT 'open', sticky boolean NOT NULL DEFAULT false, format text, deleted_at timestamptz(3), last_edited_by text NOT NULL DEFAULT '', type_definition_revision integer NOT NULL DEFAULT 1, status_definition_revision integer NOT NULL DEFAULT 1, host_session_id text);
CREATE TABLE IF NOT EXISTS content_terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), taxonomy text NOT NULL, slug text NOT NULL, name text NOT NULL,
  parent_id uuid REFERENCES content_terms(id) ON DELETE RESTRICT, depth integer NOT NULL DEFAULT 0, created_at timestamptz(3) NOT NULL DEFAULT NOW(), host_session_id text);
CREATE TABLE IF NOT EXISTS content_entry_terms (
  entry_id uuid NOT NULL REFERENCES content_entries(id) ON DELETE CASCADE,
  term_id uuid NOT NULL REFERENCES content_terms(id) ON DELETE CASCADE, PRIMARY KEY (entry_id, term_id));
CREATE TABLE IF NOT EXISTS content_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), seq bigserial NOT NULL,
  entry_id uuid NOT NULL REFERENCES content_entries(id) ON DELETE CASCADE, title text NOT NULL, body text NOT NULL, slug text NOT NULL,
  type text NOT NULL, editor text NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT NOW(), term_ids jsonb NOT NULL DEFAULT '[]', snapshot jsonb, host_session_id text);
CREATE TABLE IF NOT EXISTS content_type_definitions (
  key text PRIMARY KEY, origin text NOT NULL, version integer NOT NULL DEFAULT 1 CHECK (version > 0), active boolean NOT NULL DEFAULT true,
  current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision > 0), canonical_hash text NOT NULL, definition jsonb NOT NULL,
  shadowed_db_version integer, host_session_id text, created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS content_status_definitions (
  key text PRIMARY KEY, origin text NOT NULL, version integer NOT NULL DEFAULT 1 CHECK (version > 0), active boolean NOT NULL DEFAULT true,
  current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision > 0), canonical_hash text NOT NULL, definition jsonb NOT NULL,
  shadowed_db_version integer, host_session_id text, created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS content_definition_versions (
  definition_kind text NOT NULL, definition_key text NOT NULL, revision integer NOT NULL CHECK (revision > 0), canonical_hash text NOT NULL,
  definition jsonb NOT NULL, origin text NOT NULL, host_session_id text, created_at timestamptz(3) NOT NULL DEFAULT NOW(),
  PRIMARY KEY (definition_kind, definition_key, revision));
CREATE TABLE IF NOT EXISTS content_password_credentials (
  entry_id uuid PRIMARY KEY REFERENCES content_entries(id) ON DELETE CASCADE,
  credential_version text NOT NULL, credential text NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS content_lifecycle_journal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), operation_id text NOT NULL UNIQUE, kind text NOT NULL, entry_id uuid, definition_kind text, definition_key text,
  definition_revision integer, state text NOT NULL, payload jsonb, created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS content_import_journal (
  import_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), host_session_id text NOT NULL UNIQUE, manifest_hash text NOT NULL, plan_hash text NOT NULL, state text NOT NULL,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0), next_section text, next_offset integer, high_water_mark text, payload jsonb,
  created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS content_tombstones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entry_id uuid NOT NULL, operation_id text NOT NULL, type_key text NOT NULL, type_definition_revision integer NOT NULL,
  status_key text NOT NULL, status_definition_revision integer NOT NULL, snapshot jsonb NOT NULL, deleted_at timestamptz(3) NOT NULL DEFAULT NOW(), UNIQUE (operation_id, entry_id));
CREATE TABLE IF NOT EXISTS content_migration_checkpoints (
  migration_id text NOT NULL, adapter text NOT NULL, phase text NOT NULL, batch_ordinal integer NOT NULL DEFAULT 0, version integer NOT NULL DEFAULT 0,
  last_key text, source_count integer NOT NULL, target_count integer, source_hash text NOT NULL, target_hash text, high_water_mark text,
  created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW(), PRIMARY KEY (migration_id, adapter, phase, batch_ordinal));
CREATE TABLE IF NOT EXISTS content_migration_write_journal (
  seq bigserial PRIMARY KEY, migration_id text NOT NULL, operation text NOT NULL, entry_id text NOT NULL,
  before_value jsonb, after_value jsonb, created_at timestamptz(3) NOT NULL DEFAULT NOW());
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
