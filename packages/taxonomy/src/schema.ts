import { sql } from 'drizzle-orm'
import { boolean, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core'

export const taxonomyTerms = pgTable(
  'taxonomy_terms',
  {
    id: uuid('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
    taxonomy: text('taxonomy').notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => taxonomyTerms.id, { onDelete: 'restrict' }),
    depth: integer('depth').notNull().default(0),
    /** The import that a term came with. */
    importId: text('import_id'),
    /** True until that import is published. Nobody sees the term until then. */
    pending: boolean('pending').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().$defaultFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('taxonomy_terms_place_uq').on(t.taxonomy, sql`COALESCE(${t.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.slug),
    index('taxonomy_terms_parent_idx').on(t.taxonomy, t.parentId),
  ],
)

export const taxonomyAssignments = pgTable(
  'taxonomy_assignments',
  {
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    termId: uuid('term_id').notNull().references(() => taxonomyTerms.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.entityType, t.entityId, t.termId] }),
    index('taxonomy_assignments_term_idx').on(t.termId, t.entityType),
  ],
)

export const taxonomySchema = { taxonomyTerms, taxonomyAssignments }
export type TaxonomySchema = typeof taxonomySchema

const INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS taxonomy_terms_place_uq
  ON taxonomy_terms (taxonomy, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'), slug)`,
  'CREATE INDEX IF NOT EXISTS taxonomy_terms_parent_idx ON taxonomy_terms (taxonomy, parent_id)',
  'CREATE INDEX IF NOT EXISTS taxonomy_assignments_term_idx ON taxonomy_assignments (term_id, entity_type)',
]

/** The tables for D1, one statement each, for a migration file. `pushSchema` runs them for you. */
export function taxonomyD1Sql(): readonly string[] {
  return [
    `CREATE TABLE IF NOT EXISTS taxonomy_terms (
  id TEXT NOT NULL PRIMARY KEY,
  taxonomy TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES taxonomy_terms(id) ON DELETE RESTRICT,
  depth INTEGER NOT NULL DEFAULT 0,
  import_id TEXT,
  pending INTEGER NOT NULL DEFAULT 0 CHECK (pending IN (0, 1)),
  created_at TEXT NOT NULL
)`,
    `CREATE TABLE IF NOT EXISTS taxonomy_assignments (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  term_id TEXT NOT NULL REFERENCES taxonomy_terms(id) ON DELETE CASCADE,
  CONSTRAINT taxonomy_assignments_entity_type_entity_id_term_id_pk PRIMARY KEY (entity_type, entity_id, term_id)
)`,
    ...INDEXES,
  ]
}

/** The tables for PostgreSQL. It can run again. */
export const taxonomyMigrationSql = (): string =>
  `CREATE TABLE IF NOT EXISTS taxonomy_terms (
  id         uuid PRIMARY KEY,
  taxonomy   text NOT NULL,
  slug       text NOT NULL,
  name       text NOT NULL,
  parent_id  uuid REFERENCES taxonomy_terms(id) ON DELETE RESTRICT,
  depth      integer NOT NULL DEFAULT 0,
  import_id  text,
  pending    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS taxonomy_assignments (
  entity_type text NOT NULL,
  entity_id   text NOT NULL,
  term_id     uuid NOT NULL REFERENCES taxonomy_terms(id) ON DELETE CASCADE,
  CONSTRAINT taxonomy_assignments_entity_type_entity_id_term_id_pk PRIMARY KEY (entity_type, entity_id, term_id)
);
${INDEXES.join(';\n')};`
