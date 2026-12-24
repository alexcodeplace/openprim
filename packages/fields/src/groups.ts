import { sql } from 'drizzle-orm'
import { defineFieldGroup, type CodeFieldGroup } from './definition-lifecycle.js'
import type { SimpleFieldGroup } from './model.js'
import { rowsOf, writeOnce, type FieldsDb, type Reader } from './one-write.js'
import { canonicalFieldGroupHash, type FieldGroup } from './schema.js'

interface StoredGroup { key: string; origin: string; version: number; active: boolean | number; revision: number; hash: string; shadowed: number | null }

async function storedGroups(db: Reader): Promise<Map<string, StoredGroup>> {
  const rows = rowsOf<StoredGroup>(await db.execute(sql`SELECT key, origin, version, active, current_revision AS revision, canonical_hash AS hash,
    shadowed_db_version AS shadowed FROM field_group_definitions`))
  return new Map(rows.map((row) => [row.key, row]))
}

/**
 * Tells the database about the field groups in your code. Call it when the app starts, or when you deploy. A group that is there
 * already and did not change costs nothing. Values that were saved before a change keep the definition they were saved with.
 */
export async function registerFieldGroups(db: FieldsDb, groups: readonly (SimpleFieldGroup | FieldGroup)[]): Promise<void> {
  const defined = groups.map(defineFieldGroup)
  const twice = defined.find(({ key }, index) => defined.findIndex((other) => other.key === key) !== index)
  if (twice) throw new TypeError(`two field groups have the key ${twice.key}`)
  const wanted = await Promise.all(defined.map(async (group) => ({ group, hash: await canonicalFieldGroupHash(withoutOrigin(group)) })))
  const isCurrent = (stored: StoredGroup | undefined, hash: string) => stored?.origin === 'code' && stored.hash === hash && Boolean(stored.active)
  const before = await storedGroups(db)

  for (const { group, hash } of wanted) {
    if (isCurrent(before.get(group.key), hash)) continue
    await writeOnce(db, 'definitions', async (reader) => {
      const stored = (await storedGroups(reader)).get(group.key)
      if (isCurrent(stored, hash)) return { checks: [], writes: [], result: undefined }
      const definition = JSON.stringify(withoutOrigin(group)), now = new Date().toISOString()
      // An import can have brought versions of this group that are not the current one.
      const [last] = rowsOf<{ revision: number | string | null }>(await reader.execute(sql`SELECT MAX(revision) AS revision FROM field_definition_versions WHERE group_key = ${group.key}`))
      const revision = stored?.hash === hash ? Number(stored.revision) : Number(last?.revision ?? 0) + 1
      const version = sql`INSERT INTO field_definition_versions (group_key, revision, canonical_hash, definition, origin, created_at)
        VALUES (${group.key}, ${revision}, ${hash}, ${definition}, 'code', ${now})`
      if (!stored) {
        return {
          checks: [sql`NOT EXISTS (SELECT 1 FROM field_group_definitions WHERE key = ${group.key})`],
          writes: [version, sql`INSERT INTO field_group_definitions
            (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
            VALUES (${group.key}, 'code', 1, true, ${revision}, ${hash}, ${definition}, ${now}, ${now})`],
          result: undefined,
        }
      }
      return {
        checks: [sql`EXISTS (SELECT 1 FROM field_group_definitions WHERE key = ${group.key} AND version = ${Number(stored.version)})`],
        writes: [
          ...(stored.hash === hash ? [] : [version]),
          sql`UPDATE field_group_definitions SET origin = 'code', version = ${Number(stored.version) + 1}, active = true, current_revision = ${revision},
            canonical_hash = ${hash}, definition = ${definition}, shadowed_db_version = ${stored.origin === 'db' ? Number(stored.version) : stored.shadowed},
            updated_at = ${now} WHERE key = ${group.key}`,
        ],
        result: undefined,
      }
    })
  }
}

export function withoutOrigin({ origin: _origin, ...definition }: CodeFieldGroup): FieldGroup {
  return definition
}
