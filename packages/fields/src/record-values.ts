import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { isD1Client } from '@openprim/db/locking'
import { assertCan, can, type Actor } from '@openprim/util/actor'
import { assertReceiptReplay, fieldsReceiptWrite, fieldsRequestHash, readFieldsReceipt } from './definition-lifecycle.js'
import { assertNoImport, fieldsImportSessionIsVisible } from './definitions.js'
import { FieldValidationError, FieldValuesChangedError } from './errors.js'
import { createLocationResolverRegistry, type LocationContext } from './location.js'
import { assertOldFieldsMoved } from './migrations/old-tables.js'
import { escapeFieldPathSegment } from './migrations/recursive-eav.js'
import { toEntity, type EntityRef, type RecordRef } from './model.js'
import { rowsOf, writeOnce, type FieldsDb, type Reader } from './one-write.js'
import { isUnused, type ChangeOptions } from './record-change.js'
import { insertNode, insertNodesOnD1, snapshotAfter, snapshotEntity, snapshotStillHolds, type EntitySnapshot } from './revisions.js'
import { parseFieldGroupDefinition, type AnyFieldDefinition, type FieldGroup, type FieldValueNodeRow, type FlexibleLayout } from './schema.js'
import { createFieldTypeRegistry, type AuthorizedFieldsContext, type FieldTypeRegistry } from './types.js'
import {
  assertFitsLimits,
  encodeFieldValueNodes,
  validateFieldValue,
  type CloneDefinitionResolver,
  type FieldMediaMetadataResolver,
  type FieldValueContext,
  type FieldValueMap,
  type FlexibleRow,
  type RepeaterRow,
} from './values.js'

/** Values by the key of their group, and in it by the key of the field. */
export type GroupedValues = Readonly<Record<string, FieldValueMap>>

export interface StoredValues {
  values: GroupedValues
  /** Pass it to `setValues`, and it does not overwrite what somebody else saved in the meantime. */
  version: string
}

export interface SetValuesOptions extends ChangeOptions {
  /** The `version` that `getValues` gave. When the values are others by now, nothing is saved. */
  version?: string
  /** An id of yours for this change. The same call with the same id does nothing the second time. */
  operationId?: string
  /** What else is true for the record, when its groups are not for the whole type. For example `{ subType: 'post' }`. */
  where?: Omit<LocationContext, 'entityType' | 'entityId'>
  /** Cleans HTML. Needed for rich text. */
  sanitize?(html: string): string | Promise<string>
  /** Whether a relation may point to this record. Without it, every record is fine. */
  mayLink?(ref: RecordRef): boolean | Promise<boolean>
  /** Tells type and size of a file. Needed for fields that limit them. */
  media?: FieldMediaMetadataResolver
  /** For field types of your own. */
  fieldTypes?: FieldTypeRegistry
  cloneResolver?: CloneDefinitionResolver
}

/**
 * The values of a record. A field without a value is not there. It does not ask who wants to read them, so check first whether they
 * may see the record. Of a password you get whether there is one.
 */
export async function getValues(db: FieldsDb, ref: RecordRef, options: Pick<SetValuesOptions, 'cloneResolver'> = {}): Promise<StoredValues> {
  await assertOldFieldsMoved(db, db, isD1Client(db))
  return stored(await snapshotEntity(db, toEntity(ref), options, { publishedOnly: true }), options.cloneResolver)
}

export const stored = ({ decoded, version }: Pick<EntitySnapshot, 'decoded' | 'version'>, clones: CloneDefinitionResolver | undefined): StoredValues => ({
  values: Object.fromEntries(Object.entries(decoded).map(([key, group]) => [key, withoutEmpty(group.fields, group.values, clones)] as const)
    .filter(([, values]) => Object.keys(values).length > 0)),
  version,
})

/** Every field has a node, also when nobody filled it in. Those read as `null`, or as a group or list with nothing in it. */
/** The first required field that has nothing in it, after `withoutEmpty`. A password is not kept with the values. */
export const emptyRequired = (fields: readonly AnyFieldDefinition[], filled: FieldValueMap): string | undefined =>
  fields.find(({ key, required, type }) => required && type !== 'password' && (filled[key] === undefined || filled[key] === ''))?.key

export function withoutEmpty(fields: readonly AnyFieldDefinition[], values: FieldValueMap, clones: CloneDefinitionResolver | undefined): FieldValueMap {
  const filled = (field: AnyFieldDefinition, value: unknown): unknown => {
    if (field.type === 'group' || field.type === 'clone') return withoutEmpty(fieldsIn(field, clones), value as FieldValueMap, clones)
    if (field.type !== 'repeater' && field.type !== 'flexible') return value
    return (value as readonly Row[]).map((row) => ({ ...row, values: withoutEmpty(fieldsIn(field, clones, row), row.values, clones) }))
  }
  const result: Record<string, unknown> = {}
  for (const field of fields) {
    if (values[field.key] === undefined || values[field.key] === null) continue
    const value = filled(field, values[field.key])
    if (HOLDS_FIELDS.has(field.type) && Object.keys(value as object).length === 0) continue
    result[field.key] = value
  }
  return result
}

const HOLDS_FIELDS: ReadonlySet<string> = new Set(['group', 'clone', 'repeater', 'flexible'])
type Row = RepeaterRow & Partial<Pick<FlexibleRow, 'layoutKey'>>

/** The fields that a field consists of. In a flexible one, that depends on the layout of the row. */
function fieldsIn(field: AnyFieldDefinition, clones: CloneDefinitionResolver | undefined, row?: Row): readonly AnyFieldDefinition[] {
  if (field.type === 'clone') return clones?.resolve(field as never) ?? []
  const { fields, layouts } = field.settings as { fields?: readonly AnyFieldDefinition[]; layouts?: readonly FlexibleLayout[] }
  return fields ?? layouts?.find(({ key }) => key === row?.layoutKey)?.fields ?? []
}

/**
 * Saves values of a record. Needs the right `fields.edit`, and you check whether this person may change this record. A field that
 * you leave out keeps its value, and `null` removes it. A read-only field changes only with the right `fields.editReadOnly`, which
 * your own code has as `system`.
 */
export async function setValues(db: FieldsDb, actor: Actor, ref: RecordRef, values: GroupedValues, options: SetValuesOptions = {}): Promise<StoredValues> {
  assertCan(actor, 'fields.edit')
  const entity = toEntity(ref)
  const context: FieldValueContext = {
    ...(options.cloneResolver ? { cloneResolver: options.cloneResolver } : {}),
    ...(options.sanitize ? { sanitizer: { sanitizeHtml: options.sanitize } } : {}),
    ...(options.media ? { mediaMetadata: options.media } : {}),
    ...(options.mayLink ? { authorization: { assertTarget: (target) => assertMayLink(options.mayLink!, target) } } : {}),
  }
  const requestHash = await fieldsRequestHash({ entity, values, version: options.version ?? null })
  const receipt = { kind: 'fields:set-values', context: { actor } as AuthorizedFieldsContext, requestHash }

  return writeOnce(db, `values:${ref.type}:${ref.id}`, async (reader) => {
    await assertOldFieldsMoved(reader, db, isD1Client(db))
    await assertNoImport(reader, entity)
    const before = await snapshotEntity(reader, entity, context)
    if (options.operationId !== undefined) {
      const done = await readFieldsReceipt(reader, options.operationId)
      if (done) {
        assertReceiptReplay(done, receipt)
        return { checks: [], writes: [], result: stored(before, options.cloneResolver) }
      }
    }
    if (options.version !== undefined && options.version !== before.version) throw new FieldValuesChangedError(ref)
    if (Object.keys(values).length === 0) return { checks: [], writes: [], result: stored(before, options.cloneResolver) }

    const { checks, writes, after } = await planValues(db, reader, actor, entity, values, before, { ...options, context })
    const result = stored(after, options.cloneResolver)
    if (options.operationId !== undefined) {
      checks.push(isUnused(options.operationId))
      writes.push(fieldsReceiptWrite({ ...receipt, operationId: options.operationId, result: { version: result.version } }))
    }
    writes.push(...options.onChange?.({ action: 'values.saved', type: ref.type, id: ref.id, userId: actor.userId, at: new Date() }) ?? [])
    return { checks, writes, result }
  })
}

/** The same for the values of a record and of an options page. */
export async function planValues(
  db: FieldsDb, reader: Reader, actor: Actor, entity: EntityRef, values: GroupedValues, before: EntitySnapshot,
  options: Pick<SetValuesOptions, 'where' | 'fieldTypes'> & { context: FieldValueContext },
): Promise<{ checks: SQL[]; writes: SQLWrapper[]; after: EntitySnapshot }> {
  const { context } = options, { cloneResolver } = context, d1 = isD1Client(db)
  const groups = await currentGroups(reader, Object.keys(values))
  const writes: SQLWrapper[] = [], written: FieldValueNodeRow[] = []
  for (const [key, input] of Object.entries(values)) {
    const group = groups.get(key)
    if (!group) throw new FieldValidationError(key, 'there is no field group with this key')
    await assertGroupFits(group.definition, { ...options.where, ...entity })
    const next = await mergeValues(group.definition, before.decoded[key], input, options.fieldTypes ?? createFieldTypeRegistry(), context, can(actor, 'fields.editReadOnly'))
    const ids = new Map<string, string>()
    const nodes = encodeFieldValueNodes(group.definition, next, {
      ...entity, definitionRevision: group.revision, ...(cloneResolver ? { cloneResolver } : {}),
      nodeIdForPath: (path) => ids.get(path) ?? (ids.set(path, crypto.randomUUID()), ids.get(path)!),
    })
    const stays = before.decoded[key]?.values
    const changed = Object.keys(input).filter((field) => input[field] !== undefined && JSON.stringify(input[field]) !== JSON.stringify(stays?.[field]))
      .map((field) => `/f:${escapeFieldPathSegment(field)}/`)
    for (const node of nodes) if (changed.some((path) => `${node.path}/`.startsWith(path))) assertFitsLimits(node, `${key}.${node.fieldKey}`)
    written.push(...nodes)
    writes.push(sql`DELETE FROM field_value_nodes WHERE entity_type = ${entity.entityType} AND entity_id = ${entity.entityId} AND group_key = ${key}`)
    if (nodes.length > 0) writes.push(...(d1 ? insertNodesOnD1(nodes) : nodes.map(insertNode)))
  }
  return {
    // On PostgreSQL the locks do this, and D1's limit for one value does not count.
    checks: !d1 ? [] : [snapshotStillHolds(entity, before), ...[...groups].map(([key, { revision }]) =>
      sql`EXISTS (SELECT 1 FROM field_group_definitions WHERE key = ${key} AND current_revision = ${revision} AND active = true)`)],
    writes,
    after: await snapshotAfter(reader, before, Object.keys(values), written, context),
  }
}

/** Deletes the values, the block document and the history of a record, for example because the record itself is deleted. */
export async function removeValues(db: FieldsDb, actor: Actor, ref: RecordRef, options: ChangeOptions = {}): Promise<void> {
  assertCan(actor, 'fields.edit')
  const ofRecord = sql`entity_type = ${ref.type} AND entity_id = ${ref.id}`
  await writeOnce(db, `values:${ref.type}:${ref.id}`, async (reader) => {
    // Otherwise the older values of a record that is gone would come back.
    await assertOldFieldsMoved(reader, db, isD1Client(db))
    return {
      checks: [],
      writes: [
        sql`DELETE FROM field_value_nodes WHERE ${ofRecord}`,
        sql`DELETE FROM field_block_documents WHERE ${ofRecord}`,
        sql`DELETE FROM field_revisions WHERE ${ofRecord}`,
        ...options.onChange?.({ action: 'values.removed', type: ref.type, id: ref.id, userId: actor.userId, at: new Date() }) ?? [],
      ],
      result: undefined,
    }
  })
}

async function assertMayLink(mayLink: NonNullable<SetValuesOptions['mayLink']>, target: { entityType: string; id: string }): Promise<void> {
  if (!await mayLink({ type: target.entityType, id: target.id })) throw new FieldValidationError('value', 'points to a record that is not available')
}

interface CurrentGroup { readonly definition: FieldGroup; readonly revision: number }

async function currentGroups(reader: Reader, keys: readonly string[]): Promise<Map<string, CurrentGroup>> {
  if (keys.length === 0) return new Map()
  const rows = rowsOf<{ key: string; revision: number; definition: unknown }>(await reader.execute(sql`
    SELECT key, current_revision AS revision, definition FROM field_group_definitions
    WHERE active = true AND ${fieldsImportSessionIsVisible(sql`field_group_definitions.host_session_id`)}
      AND key IN (SELECT key FROM json_each(${JSON.stringify(Object.fromEntries(keys.map((key) => [key, 0])))}))`))
  return new Map(rows.map(({ key, revision, definition }) => [key, {
    definition: parseFieldGroupDefinition(typeof definition === 'string' ? JSON.parse(definition) : definition), revision: Number(revision),
  }]))
}

/** Says so when a group asks for something that the caller did not tell, instead of guessing. */
async function assertGroupFits(group: FieldGroup, context: LocationContext): Promise<void> {
  const known = context as unknown as Record<string, unknown>
  const missing = new Set<string>()
  const locations = createLocationResolverRegistry()
  for (const rules of group.location) {
    const unknown = rules.map(({ parameter }) => parameter).filter((parameter) => {
      if (parameter === 'actorRole') return context.actorRoles === undefined
      if (parameter.startsWith('taxonomy')) return context.taxonomy === undefined
      return known[parameter] === undefined
    })
    if (unknown.length > 0) unknown.forEach((parameter) => missing.add(parameter))
    else if (await locations.evaluate([rules], context)) return
  }
  throw new FieldValidationError(group.key, missing.size > 0
    ? `tell in "where" what the record has as ${[...missing].join(', ')}`
    : 'this field group is not for this record')
}

async function mergeValues(
  group: FieldGroup,
  before: EntitySnapshot['decoded'][string] | undefined,
  input: FieldValueMap,
  fieldTypes: FieldTypeRegistry,
  context: FieldValueContext,
  mayEditReadOnly: boolean,
): Promise<FieldValueMap> {
  const { cloneResolver: clones } = context, stays = before ? withoutEmpty(before.fields, before.values, clones) : {}
  const at = (field: string) => `${group.key}.${field}`
  for (const key of Object.keys(input)) if (!group.fields.some((field) => field.key === key)) throw new FieldValidationError(at(key), 'there is no such field')
  const check = async (field: AnyFieldDefinition, value: unknown) => {
    try {
      return await validateFieldValue(field, value, fieldTypes, context)
    } catch (error) {
      if (!(error instanceof FieldValidationError)) throw error
      throw new FieldValidationError(error.field.startsWith('value') ? at(field.key) + error.field.slice('value'.length) : at(field.key), error.detail)
    }
  }
  const next: Record<string, unknown> = {}
  for (const field of group.fields) {
    const given = input[field.key], kept = stays[field.key]
    if (given === undefined) {
      if (kept === undefined) continue
      const same = before?.fields.find(({ key }) => key === field.key)
      // The field was changed since: the value has to fit it as it is now.
      next[field.key] = JSON.stringify(same) === JSON.stringify(field) || hasPassword(field, context) ? kept : await check(field, kept)
    } else if (given !== null) {
      if (hasPassword(field, context)) throw new FieldValidationError(at(field.key), 'passwords are not kept here')
      next[field.key] = await check(field, given)
    }
  }
  const filled = withoutEmpty(group.fields, next, clones)
  const empty = emptyRequired(group.fields, filled)
  if (empty !== undefined) throw new FieldValidationError(at(empty), 'is required')
  const changed = mayEditReadOnly ? null : await changedReadOnly(group.fields.filter(({ key }) => input[key] !== undefined), stays, filled, group.key, clones)
  if (changed) throw new FieldValidationError(changed, 'is read-only')
  return next
}

/** The first read-only field that has another value than before. In a new row, that is one that has a value at all. */
async function changedReadOnly(
  fields: readonly AnyFieldDefinition[], before: FieldValueMap, after: FieldValueMap, path: string, clones: CloneDefinitionResolver | undefined,
): Promise<string | null> {
  for (const field of fields) {
    const was = before[field.key], is = after[field.key], at = `${path}.${field.key}`
    if (field.readOnly) {
      if (await fieldsRequestHash(was ?? null) !== await fieldsRequestHash(is ?? null)) return at
      continue
    }
    if (!HOLDS_FIELDS.has(field.type)) continue
    if (field.type === 'group' || field.type === 'clone') {
      const changed = await changedReadOnly(fieldsIn(field, clones), (was ?? {}) as FieldValueMap, (is ?? {}) as FieldValueMap, at, clones)
      if (changed) return changed
      continue
    }
    for (const [index, row] of ((is ?? []) as readonly Row[]).entries()) {
      const old = ((was ?? []) as readonly Row[]).find(({ rowId, layoutKey }) => rowId === row.rowId && layoutKey === row.layoutKey)
      const changed = await changedReadOnly(fieldsIn(field, clones, row), old?.values ?? {}, row.values, `${at}.${index}`, clones)
      if (changed) return changed
    }
  }
  return null
}

function hasPassword(field: AnyFieldDefinition, context: FieldValueContext): boolean {
  const inside = (fields: readonly AnyFieldDefinition[]) => fields.some((child) => hasPassword(child, context))
  switch (field.type) {
    case 'password': return true
    case 'group': case 'repeater': return inside((field.settings as { fields: readonly AnyFieldDefinition[] }).fields)
    case 'flexible': return (field.settings as { layouts: readonly FlexibleLayout[] }).layouts.some(({ fields }) => inside(fields))
    case 'clone': return context.cloneResolver !== undefined && inside(context.cloneResolver.resolve(field as never))
    default: return false
  }
}
