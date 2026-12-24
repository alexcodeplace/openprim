import { sql, type SQL } from 'drizzle-orm'
import { rowsOf, type Reader } from './one-write.js'

/** `group:profile@2` or `block:hero@1`. */
export type VersionName = `${'group' | 'block'}:${string}@${number}`

const PER_QUERY = 40

function* parts<T>(all: readonly T[]): Generator<readonly T[]> {
  for (let at = 0; at < all.length; at += PER_QUERY) yield all.slice(at, at + PER_QUERY)
}

/**
 * Undoing an import takes its versions of groups and blocks away. Records of the types that were imported are compared as a whole. This
 * looks for one of another type, or a shared block, that was saved with such a version since. It could not be read without it.
 *
 * `unchanged` is for the batch on D1: it is still true when nothing like that was saved after this was read.
 */
export async function findUseOutside(db: Reader, versions: readonly VersionName[], entityTypes: readonly string[]): Promise<{ use: { version: VersionName; by: string } | null; unchanged: SQL }> {
  if (versions.length === 0) return { use: null, unchanged: sql`TRUE` }
  const imported = new Set(['options', ...entityTypes]), wanted = new Set<string>(versions)
  const groups = versions.filter((name) => name.startsWith('group:')).map((name) => name.slice('group:'.length))
  // A document pins `block:hero` and `group:profile`. A kept version has the plain keys, for its groups and inside its blocks.
  const pins = [...new Set(versions.map((name) => name.slice(0, name.lastIndexOf('@'))))]
  const read = async (query: SQL) => rowsOf<{ type: string; id: string; versions: unknown; document?: unknown }>(await db.execute(query)).filter(({ type }) => !imported.has(type))
  const found = (version: string | undefined, { type, id }: { type: string; id: string }) => ({ use: { version: version as VersionName, by: `${type} ${id}` }, unchanged })

  // What is read here comes after it, so a change in between is seen in the batch.
  const [seen] = rowsOf<{ seen: string }>(await db.execute(sql`SELECT ${savedOutside(list([...imported]))} AS seen`))
  const others = sql`SELECT value FROM json_each(${JSON.stringify([...imported])})`
  const unchanged = sql`${savedOutside(others)} = ${seen!.seen}
    AND NOT EXISTS (SELECT 1 FROM field_value_nodes WHERE entity_type NOT IN (${others}) AND group_key || '@' || definition_revision IN (SELECT value FROM json_each(${JSON.stringify(groups)})))`

  for (const some of parts(groups)) {
    const [node] = await read(sql`SELECT entity_type AS type, MIN(entity_id) AS id, group_key || '@' || definition_revision AS versions
      FROM field_value_nodes WHERE group_key || '@' || definition_revision IN (${list(some)}) GROUP BY entity_type, group_key, definition_revision`)
    if (node) return found(`group:${String(node.versions)}`, node)
  }
  for (const some of parts(pins)) {
    const quoted = (names: readonly string[]) => names.map((name) => JSON.stringify(name)), keys = quoted([...new Set(some.map((pin) => pin.slice(pin.indexOf(':') + 1)))])
    const names = (column: string, any = keys) => sql`(${sql.join(any.map((key) => sql`replace(CAST(${sql.identifier(column)} AS text), ${key}, '') <> CAST(${sql.identifier(column)} AS text)`), sql` OR `)})`
    const documents = [
      ...await read(sql`SELECT entity_type AS type, entity_id AS id, document, definition_versions AS versions FROM field_block_documents WHERE ${names('definition_versions', quoted(some))}`),
      ...await read(sql`SELECT 'shared block' AS type, id, document, definition_versions AS versions FROM field_reusable_blocks WHERE ${names('definition_versions', quoted(some))}`),
    ]
    for (const row of documents) {
      // The document can have two versions of a block. What is pinned names the newest one.
      const version = [...pinned(row.versions), ...namedIn((fromJson(row.document) as Stored | null)?.roots)].find((name) => wanted.has(name))
      if (version) return found(version, row)
    }
    const kept = await read(sql`SELECT entity_type AS type, entity_id AS id, definition_versions AS versions, block_document AS document
      FROM field_revisions WHERE ${names('definition_versions')} OR (block_document IS NOT NULL AND ${names('block_document')})`)
    for (const row of kept) {
      const version = [...pinned(row.versions).map((name) => `group:${name}`), ...namedIn((fromJson(row.document) as Stored | null)?.roots)].find((name) => wanted.has(name))
      if (version) return found(version, row)
    }
  }
  return { use: null, unchanged }
}

const pinned = (versions: unknown) => Object.entries(fromJson(versions) as Record<string, number>).map(([key, revision]) => `${key}@${revision}`)
const list = (values: readonly string[]) => sql.join(values.map((value) => sql`${value}`), sql`, `)
const fromJson = (value: unknown): unknown => typeof value === 'string' ? JSON.parse(value) : value

/** Blocks of records get a new version with every change, and a version of a record is only ever added or deleted. */
const savedOutside = (imported: SQL) => sql`(
  (SELECT COUNT(*) || ' ' || COALESCE(SUM(version), 0) || ' ' || COALESCE(CAST(MAX(updated_at) AS text), '') FROM field_block_documents WHERE entity_type NOT IN (${imported})) || ' ' ||
  (SELECT COUNT(*) || ' ' || COALESCE(SUM(version), 0) || ' ' || COALESCE(CAST(MAX(updated_at) AS text), '') FROM field_reusable_blocks) || ' ' ||
  (SELECT COUNT(*) || ' ' || COALESCE(CAST(MAX(created_at) AS text), '') FROM field_revisions WHERE entity_type NOT IN (${imported})))`

interface StoredNode { kind: string; type: string; blockDefinitionRevision: number; fieldGroups?: { groupKey: string; definitionRevision: number }[]; children?: StoredNode[] }
interface Stored { roots?: StoredNode[] }

function namedIn(nodes: readonly StoredNode[] = []): string[] {
  return nodes.filter(({ kind }) => kind === 'inline').flatMap(({ type, blockDefinitionRevision, fieldGroups = [], children }) =>
    [`block:${type}@${blockDefinitionRevision}`, ...fieldGroups.map(({ groupKey, definitionRevision }) => `group:${groupKey}@${definitionRevision}`), ...namedIn(children)])
}
