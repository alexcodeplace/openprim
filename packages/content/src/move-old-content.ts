import { sql } from 'drizzle-orm'
import { isD1Client } from '@openprim/db/locking'
import { assignedTerms } from '@openprim/taxonomy/sql'
import type { ContentTypeInput } from './define-type.js'
import { ContentLifecycleError } from './lifecycle.js'
import { ENTITY_TYPE } from './model.js'
import type { ContentDb } from './query.js'
import { registerContentTypes, saveDefinitions } from './register.js'
import type { ContentTypeDefinition } from './registry.js'
import { finishedImport, followDefinition, readRows, type ContentSqlReader } from './rows.js'
import type { ContentDefinitionKind } from './schema.js'
import { defaultContentStatuses, plainStatus, wordsOf, type ContentStatusDefinition } from './status.js'

export interface MovedContent {
  /** Statuses that entries have and your code doesn't. Visitors don't see these entries. People who may edit them do. */
  readonly statuses: readonly string[]
  /** Statuses whose name can't be a key. Nobody sees these entries until you give them another one. */
  readonly skipped: readonly string[]
}

const KEY = /^[a-z][a-z0-9_-]{0,63}$/

/**
 * Makes entries that an earlier version saved readable for this one, which wants a definition for each type and status. Run it
 * once, after `pushSchema`, with the types from your code. The entries themselves stay as they are, and running it again does
 * no harm. When entries have a type that is neither in `types` nor registered, it changes nothing and throws an error that names
 * all of these types, because only you know which of them are public.
 */
export async function moveOldContent(
  db: ContentDb,
  { types = [], statuses = defaultContentStatuses() }: { types?: readonly (ContentTypeDefinition | ContentTypeInput)[]; statuses?: readonly ContentStatusDefinition[] } = {},
): Promise<MovedContent> {
  const decided = new Set(types.filter((type) => typeof type.public === 'boolean').map(({ key }) => key))
  const missing = (await withoutDefinition(db, 'type')).filter((key) => !decided.has(key))
  if (missing.length > 0) throw await undecided(db, missing)
  await registerContentTypes(db, types, { statuses })
  const others = await withoutDefinition(db, 'status'), hidden = others.filter((key) => KEY.test(key))
  await saveDefinitions(db, hidden.map((key) => ({ kind: 'status' as const, origin: 'db' as const, definition: plainStatus(key) })))
  for (const kind of ['type', 'status'] as const) await run(db, followDefinition(kind))
  // An earlier migration wrote down every change of an entry, for as long as it took.
  const triggers = isD1Client(db) ? ['insert', 'update', 'delete'].map((change) => `DROP TRIGGER IF EXISTS content_model_migration_write_${change}`)
    : ['DROP TRIGGER IF EXISTS content_model_migration_write_trigger ON content_entries', 'DROP FUNCTION IF EXISTS content_model_migration_journal_fn()']
  for (const statement of triggers) await run(db, sql.raw(statement))
  return { statuses: hidden, skipped: others.filter((key) => !KEY.test(key)) }
}

const run = (db: ContentSqlReader, query: ReturnType<typeof sql.raw>) => db.execute(query)

async function withoutDefinition(db: ContentDb, kind: ContentDefinitionKind): Promise<string[]> {
  const column = sql.identifier(kind)
  const rows = await readRows<{ key: string }>(db, sql`SELECT DISTINCT ${column} AS key FROM content_entries
    WHERE ${column} NOT IN (SELECT key FROM ${sql.identifier(`content_${kind}_definitions`)}) AND ${finishedImport('content_entries')} ORDER BY 1`)
  return rows.map(({ key }) => key)
}

/** Says what to add to `types`, with the taxonomies that the entries have terms of. */
async function undecided(db: ContentDb, missing: readonly string[]): Promise<ContentLifecycleError> {
  const used = await readRows<{ type: string; taxonomy: string }>(db, sql`SELECT DISTINCT e.type, t.taxonomy FROM content_entries e
    JOIN ${assignedTerms(ENTITY_TYPE)} AS t ON t.record_id = CAST(e.id AS text) ORDER BY 1, 2`)
  const lines = missing.map((key) => {
    if (!KEY.test(key)) return `${JSON.stringify(key)} can't be a key. Give its entries another type first: UPDATE content_entries SET type = '…' WHERE type = '${key.replaceAll("'", "''")}'`
    const taxonomies = used.filter(({ type }) => type === key).map(({ taxonomy }) => `'${taxonomy}'`)
    return `{ key: '${key}', name: '${wordsOf(key)}', public: …${taxonomies.length > 0 ? `, taxonomies: [${taxonomies.join(', ')}]` : ''} }`
  })
  return new ContentLifecycleError('integrity', `entries have types that are not in "types", so nothing was changed. Add each of them, with public: true when visitors may see its entries and public: false when not:\n${lines.join('\n')}`)
}
