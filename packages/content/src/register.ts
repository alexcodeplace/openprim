import { writeOnce } from '@openprim/db/one-write'
import { sql, type SQL } from 'drizzle-orm'
import type { ContentTypeInput } from './define-type.js'
import { __contentCodeReconciliationInternals as code } from './definition-lifecycle.js'
import { canonicalContentMigrationHash } from './canonical-hash.js'
import type { ContentDb } from './query.js'
import { __contentRegistryInternals, ContentDefinitionError, definitionVersionInsert, type ContentTypeDefinition } from './registry.js'
import { followDefinition, lockContentDefinitions, readRows, type ContentSqlReader } from './rows.js'
import type { ContentDefinitionKind, ContentSchemaValue } from './schema.js'
import { __contentStatusInternals, defaultContentStatuses, plainStatus, type ContentStatusDefinition } from './status.js'

type Definition = ContentTypeDefinition | ContentStatusDefinition
export interface Wanted { readonly kind: ContentDefinitionKind; readonly definition: Definition; readonly origin: 'code' | 'db' }

/**
 * Tells the database about the content types in your code, and about the statuses that entries can have. Call it when the app
 * starts, or when you deploy. What is there already and did not change costs nothing.
 *
 * A change of a type counts for its entries at once. It is refused when some of them would not fit any more, for example because
 * their status is no longer allowed. A type that you leave out stays as it is.
 */
export async function registerContentTypes(
  db: ContentDb,
  types: readonly (ContentTypeDefinition | ContentTypeInput)[],
  { statuses = defaultContentStatuses() }: { statuses?: readonly ContentStatusDefinition[] } = {},
): Promise<void> {
  const next = code.normalizedCodeSnapshot({ version: '1', types: types as never, statuses: statuses as never })
  await saveDefinitions(db, [
    ...next.statuses.map(({ origin, ...definition }) => ({ kind: 'status' as const, definition, origin })),
    ...next.types.map(({ origin, ...definition }) => ({ kind: 'type' as const, definition, origin })),
  ])
}

export async function saveDefinitions(db: ContentDb, wanted: readonly Wanted[]): Promise<void> {
  const hashed = await Promise.all(wanted.map(async (item) => ({ ...item, hash: await canonicalContentMigrationHash(item.definition) })))
  if ((await plan(db, hashed)).length === 0) return
  await writeOnce(db, { lock: '@openprim/content:definitions' }, async (reader) => {
    await lockContentDefinitions(reader, 'type')
    await lockContentDefinitions(reader, 'status')
    const changes = await plan(reader, hashed)
    return { checks: changes.map(({ check }) => check), writes: changes.flatMap(({ writes }) => writes), result: undefined }
  })
}

type StoredDefinition = Awaited<ReturnType<typeof __contentRegistryInternals.definitionRows>>[number]
interface Change { readonly check: SQL; readonly writes: readonly SQL[] }

async function plan(db: ContentSqlReader, wanted: readonly (Wanted & { hash: string })[]): Promise<Change[]> {
  const [typeRows, statusRows] = [await __contentRegistryInternals.definitionRows(db, 'type'), await __contentStatusInternals.statusRows(db)]
  const changes: Change[] = []
  for (const { kind, definition, origin, hash } of wanted) {
    const table = sql.identifier(`content_${kind}_definitions`), json = JSON.stringify(definition), now = new Date().toISOString(), { key } = definition
    const stored = (kind === 'type' ? typeRows : statusRows).find((row) => row.key === key)
    const version = (revision: number) => definitionVersionInsert({ kind, key, revision, canonicalHash: hash, definition: definition as unknown as ContentSchemaValue, origin })
    if (!stored) {
      // A type that was deleted keeps its versions, so one with the same key goes on after them.
      const [last] = await readRows<{ revision: number | string | null }>(db, sql`SELECT MAX(revision) AS revision FROM content_definition_versions WHERE definition_kind = ${kind} AND definition_key = ${key}`)
      const revision = Number(last?.revision ?? 0) + 1
      changes.push({
        check: sql`NOT EXISTS (SELECT 1 FROM ${table} WHERE key = ${key})`,
        writes: [version(revision), sql`INSERT INTO ${table} (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
          VALUES (${key}, ${origin}, 1, true, ${revision}, ${hash}, ${json}, ${now}, ${now})`, followDefinition(kind, key)],
      })
      continue
    }
    // moveOldContent makes a definition only for what has none. The app can have registered it in the meantime.
    if (origin === 'db') continue
    if (stored.canonicalHash === hash && stored.origin === origin && __contentRegistryInternals.bool(stored.active)) continue
    // Nobody has said yet what a status of moveOldContent means, so the code can still do it.
    const undecided = kind === 'status' && stored.origin === 'db' && stored.canonicalHash === await canonicalContentMigrationHash(plainStatus(key))
    if (stored.canonicalHash !== hash && !undecided) await assertStillFits(db, kind, stored, definition)
    const revision = Number(stored.currentRevision) + Number(stored.canonicalHash !== hash)
    changes.push({
      check: sql`EXISTS (SELECT 1 FROM ${table} WHERE key = ${key} AND version = ${Number(stored.version)})`,
      writes: [
        ...(stored.canonicalHash === hash ? [] : [version(revision)]),
        sql`UPDATE ${table} SET origin = ${origin}, version = ${Number(stored.version) + 1}, active = true, current_revision = ${revision}, canonical_hash = ${hash},
          definition = ${json}, shadowed_db_version = ${stored.origin === 'db' && origin === 'code' ? Number(stored.version) : stored.shadowedDbVersion}, updated_at = ${now}
          WHERE key = ${key}`,
        followDefinition(kind, key),
      ],
    })
  }
  if (changes.length > 0) {
    const types = wanted.filter(({ kind }) => kind === 'type').map(({ definition }) => ({ ...definition as ContentTypeDefinition, origin: 'code' as const }))
    code.validateCodeContentRoutes(typeRows.map(code.resolvedTypeRow), { version: '1', types, statuses: [] })
  }
  return changes
}

async function assertStillFits(db: ContentSqlReader, kind: ContentDefinitionKind, stored: StoredDefinition, definition: Definition): Promise<void> {
  const problems: string[] = []
  if (kind === 'type') {
    const { statusKeys, hierarchical } = definition as ContentTypeDefinition
    const used = await readRows<{ status: string }>(db, sql`SELECT DISTINCT status FROM content_entries WHERE type = ${stored.key}`)
    problems.push(...used.filter(({ status }) => statusKeys && !statusKeys.includes(status)).map(({ status }) => `the status ${status}`))
    if (!hierarchical && (await readRows(db, sql`SELECT 1 AS found FROM content_entries WHERE type = ${stored.key} AND parent_id IS NOT NULL LIMIT 1`)).length > 0) problems.push('a parent')
  } else if (!code.contentCodeStatusMappingCompatible(code.resolvedStatusRow(stored), definition as ContentStatusDefinition)
    && (await readRows(db, sql`SELECT 1 AS found FROM content_entries WHERE status = ${stored.key} LIMIT 1`)).length > 0) {
    problems.push('another meaning')
  }
  if (problems.length > 0) {
    throw new ContentDefinitionError('strategy-conflict', `the ${kind} ${stored.key} has entries with ${problems.join(', ')}. Change them first, or use previewContentCodeReconciliation`)
  }
}
