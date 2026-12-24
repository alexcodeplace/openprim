import { sql } from 'drizzle-orm'
import type { BlockDocument } from './blocks.js'
import { FieldsLifecycleError } from './definition-lifecycle.js'
import { fieldsImportSessionIsVisible } from './definitions.js'
import type { FieldDefinitionVersionExport } from './import.js'
import type { EntityRef } from './model.js'
import { rowsOf, type Reader } from './one-write.js'
import { createPortableCloneProjector } from './portable-clones.js'
import { asOfToday, changedReadOnly, inlineBlocks, withoutEmpty } from './read-only.js'
import type { FieldGroup } from './schema.js'
import type { FieldTypeRegistry } from './types.js'
import type { CloneDefinitionResolver, FieldValueMap } from './values.js'

const parse = (definition: unknown) => (typeof definition === 'string' ? JSON.parse(definition) : definition) as FieldGroup
/** The groups as they are on this site today. */
const groupsOfToday = async (db: Reader) => new Map(rowsOf<{ key: string; definition: unknown }>(await db.execute(sql`SELECT key, definition FROM field_group_definitions
  WHERE active = true AND ${fieldsImportSessionIsVisible(sql`field_group_definitions.host_session_id`)}`)).map(({ key, definition }) => [key, parse(definition)]))
const hasReadOnly = (group: FieldGroup | undefined): boolean => group !== undefined && JSON.stringify(group).includes('"readOnly":true')

/** Most sites have no read-only fields, and then there is nothing to compare. */
export const anyReadOnly = async (db: Reader, file: readonly FieldDefinitionVersionExport[]): Promise<boolean> =>
  file.some(({ definition }) => hasReadOnly(definition)) || [...(await groupsOfToday(db)).values()].some(hasReadOnly)

/** A record that is here already: what it has, and what an import gives it. */
export interface ReplacedRecord {
  readonly section: 'entities' | 'options' | 'blockDocuments'
  readonly ref: EntityRef
  /** The rows that are here, and the values of the file with the versions that the file has of their groups. */
  readonly values?: { readonly before: readonly unknown[]; readonly after: Readonly<Record<string, unknown>>; readonly versions: Readonly<Record<string, number>> }
  /** The document of the file already names the versions as they are here. */
  readonly blocks?: { readonly before: BlockDocument | undefined; readonly after: BlockDocument }
}

/**
 * The read-only fields that would get another value, or lose the one that they have. The rule is the one of `setValues` and `saveBlocks`, so
 * a new row or block can have the default of the field. `revisionHere` says which number a version of the file has on this site.
 */
export async function readOnlyFieldsChanged(
  db: Reader, records: readonly ReplacedRecord[], file: readonly FieldDefinitionVersionExport[], revisionHere: (groupKey: string, revision: number) => number,
  registry: FieldTypeRegistry, clones: CloneDefinitionResolver | undefined,
): Promise<{ section: ReplacedRecord['section']; at: string }[]> {
  if (records.length === 0) return []
  const { exportEntityValues } = await import('./export.js')
  const stored = rowsOf<{ groupKey: string; revision: number | string; canonicalHash: string; definition: unknown }>(await db.execute(sql`
    SELECT group_key AS "groupKey", revision, canonical_hash AS "canonicalHash", definition FROM field_definition_versions`)).map((row) => ({ ...row, definition: parse(row.definition) }))
  const today = await groupsOfToday(db)
  const nameOf = (groupKey: string, revision: number | string) => `${groupKey}@${revision}`
  const here = new Map(stored.map((version) => [nameOf(version.groupKey, version.revision), version.definition]))
  const inFile = new Map(file.map((version) => [nameOf(version.groupKey, version.revision), version.definition]))
  const imported = new Map(file.map((version) => [nameOf(version.groupKey, revisionHere(version.groupKey, version.revision)), version.definition]))
  const known = (definition: FieldGroup | undefined, name: string): FieldGroup => {
    if (!definition) throw new FieldsLifecycleError('integrity', 'field definition is unavailable', name)
    return definition
  }
  // Values of a pinned clone are stored and exported like those of a group.
  const expandedHere = createPortableCloneProjector(stored), expandedInFile = createPortableCloneProjector(file)
  const firstChange = (own: FieldGroup, now: FieldGroup | undefined, before: FieldValueMap | null, after: FieldValueMap, path: string) => {
    const fields = asOfToday(own.fields, now?.fields, true)
    return changedReadOnly(fields, before, withoutEmpty(fields, after, clones), path, clones)
  }

  const changed: { section: ReplacedRecord['section']; at: string }[] = []
  for (const { section, ref, values, blocks } of records) {
    const add = (path: string | null) => { if (path !== null) changed.push({ section, at: `${ref.entityType}:${ref.entityId} ${path}` }) }
    if (values) {
      const groups = Object.keys(values.after).map((key) => {
        const now = today.get(key)
        return { key, own: expandedInFile(known(inFile.get(nameOf(key, values.versions[key]!)), key)), now: now && expandedHere(now) }
      }).filter(({ own, now }) => hasReadOnly(own) || hasReadOnly(now))
      const rows = (values.before as readonly { groupKey: string }[]).filter(({ groupKey }) => groups.some(({ key }) => key === groupKey))
      const before = await exportEntityValues(rows as never, ref, registry, async (key, revision) => expandedHere(known(here.get(nameOf(key, revision)), key)), [])
      for (const { key, own, now } of groups) {
        const was = before.values[key]
        const stays = was ? withoutEmpty(expandedHere(known(here.get(nameOf(key, before.definitionVersions[key]!)), key)).fields, was as FieldValueMap, clones) : {}
        add(await firstChange(own, now, stays, values.after[key] as FieldValueMap, key))
      }
    }
    if (!blocks) continue
    const old = new Map(inlineBlocks(blocks.before?.roots ?? []).map(({ block }) => [block.id, block]))
    const fieldsOf = (key: string, revision: number) => known(imported.get(nameOf(key, revision)) ?? here.get(nameOf(key, revision)), key)
    for (const { block, at } of inlineBlocks(blocks.after.roots)) {
      const same = old.get(block.id)
      for (const { groupKey, definitionRevision, values: after } of block.fieldGroups) {
        const own = fieldsOf(groupKey, definitionRevision), now = today.get(groupKey)
        if (!hasReadOnly(own) && !hasReadOnly(now)) continue
        const was = same?.type === block.type ? same.fieldGroups.find((group) => group.groupKey === groupKey) : undefined
        const stays = was ? withoutEmpty(fieldsOf(groupKey, was.definitionRevision).fields, was.values, clones) : null
        add(await firstChange(own, now, stays, after, `${at}.fieldGroups.${groupKey}`))
      }
    }
  }
  return changed
}
