import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { completeContentType, type ContentTypeInput } from './define-type.js'
import type { ContentDb } from './query.js'
import { registerContentTypes, saveDefinitions } from './register.js'
import { normalizeContentTypeDefinition, type ContentTypeDefinition } from './registry.js'
import { finishedImport, readRows } from './rows.js'
import type { ContentDefinitionKind } from './schema.js'
import { defaultContentStatuses, type ContentStatusDefinition } from './status.js'

export interface MovedContent {
  /** Types that entries have and your code doesn't. Each got a definition, named after its key. */
  readonly types: readonly string[]
  /** The same for statuses. */
  readonly statuses: readonly string[]
  /** Types and statuses whose name can't be a key. Nobody sees these entries until you give them another one. */
  readonly skipped: readonly string[]
}

const KEY = /^[a-z][a-z0-9_-]{0,63}$/

/**
 * Makes entries that an earlier version saved readable for this one, which wants a definition for each type and status. Run it
 * once, after `pushSchema`, with the types from your code. The entries themselves stay as they are, and running it again does
 * no harm.
 */
export async function moveOldContent(
  db: ContentDb,
  { types = [], statuses = defaultContentStatuses() }: { types?: readonly (ContentTypeDefinition | ContentTypeInput)[]; statuses?: readonly ContentStatusDefinition[] } = {},
): Promise<MovedContent> {
  await registerContentTypes(db, types, { statuses })
  const [otherTypes, otherStatuses] = [await withoutDefinition(db, 'type'), await withoutDefinition(db, 'status')]
  const used = await readRows<{ type: string; taxonomy: string }>(db, sql`SELECT DISTINCT e.type, t.taxonomy FROM content_entries e
    JOIN content_entry_terms et ON et.entry_id = e.id JOIN content_terms t ON t.id = et.term_id`)
  const taxonomiesOf = (key: string) => used.filter(({ type }) => type === key).map(({ taxonomy }) => taxonomy)
  await saveDefinitions(db, [
    ...otherStatuses.filter((key) => KEY.test(key)).map((key) => ({ kind: 'status' as const, origin: 'db' as const, definition: plainStatus(key) })),
    ...otherTypes.filter((key) => KEY.test(key)).map((key) => ({
      kind: 'type' as const, origin: 'db' as const, definition: normalizeContentTypeDefinition(completeContentType({ key, name: words(key), public: true, taxonomies: taxonomiesOf(key) })),
    })),
  ])
  for (const kind of ['type', 'status'] as const) {
    const [key, revision, table] = [sql.raw(`content_entries.${kind}`), sql.identifier(`${kind}_definition_revision`), sql.identifier(`content_${kind}_definitions`)]
    await run(db, sql`UPDATE content_entries SET ${revision} = (SELECT d.current_revision FROM ${table} d WHERE d.key = ${key})
      WHERE EXISTS (SELECT 1 FROM ${table} d WHERE d.key = ${key} AND d.current_revision <> content_entries.${revision}) AND ${finishedImport('content_entries')}`)
  }
  // An earlier migration wrote down every change of an entry, for as long as it took.
  const triggers = isD1Client(db) ? ['insert', 'update', 'delete'].map((change) => `DROP TRIGGER IF EXISTS content_model_migration_write_${change}`)
    : ['DROP TRIGGER IF EXISTS content_model_migration_write_trigger ON content_entries', 'DROP FUNCTION IF EXISTS content_model_migration_journal_fn()']
  for (const statement of triggers) await run(db, sql.raw(statement))
  const fits = (key: string) => KEY.test(key)
  return { types: otherTypes.filter(fits), statuses: otherStatuses.filter(fits), skipped: [...otherTypes, ...otherStatuses].filter((key) => !fits(key)) }
}

const run = (db: ContentDb, query: ReturnType<typeof sql.raw>) => (db as Querier).execute(query)

async function withoutDefinition(db: ContentDb, kind: ContentDefinitionKind): Promise<string[]> {
  const column = sql.identifier(kind)
  const rows = await readRows<{ key: string }>(db, sql`SELECT DISTINCT ${column} AS key FROM content_entries
    WHERE ${column} NOT IN (SELECT key FROM ${sql.identifier(`content_${kind}_definitions`)}) AND ${finishedImport('content_entries')} ORDER BY 1`)
  return rows.map(({ key }) => key)
}

const words = (key: string) => key.replaceAll(/[-_]+/g, ' ').trim().replace(/\b\p{L}/gu, (letter) => letter.toUpperCase())

const plainStatus = (key: string): ContentStatusDefinition => ({
  key, label: words(key), published: false, internal: false, excludeFromSearch: true, publiclyQueryable: false,
  showInAdminAll: true, showInAdminStatusFilter: true, dateLabel: 'lastModified', transitionInput: 'none',
})
