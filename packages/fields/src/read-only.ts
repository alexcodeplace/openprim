import { sql } from 'drizzle-orm'
import { can, type Actor } from '@openprim/util/actor'
import type { BlockDocument, BlockFieldGroupValue, BlockNode, InlineBlockNode } from './blocks.js'
import { FieldsLifecycleError, fieldsRequestHash } from './definition-lifecycle.js'
import { fieldsImportSessionIsVisible, resolveFieldDefinitionVersion } from './definitions.js'
import { FieldValidationError } from './errors.js'
import { rowsOf, type Reader } from './one-write.js'
import { parseFieldGroupDefinition, type AnyFieldDefinition, type FieldGroup, type FlexibleLayout } from './schema.js'
import { createFieldTypeRegistry, type FieldsContext } from './types.js'
import { validateFieldValue, type CloneDefinitionResolver, type FieldValueMap, type FlexibleRow, type RepeaterRow } from './values.js'

type Fields = readonly AnyFieldDefinition[]
type Clones = CloneDefinitionResolver | undefined
type Row = RepeaterRow & Partial<Pick<FlexibleRow, 'layoutKey'>>
type Holder = { fields?: Fields; layouts?: readonly FlexibleLayout[] }

const HOLDS_FIELDS: ReadonlySet<string> = new Set(['group', 'clone', 'repeater', 'flexible'])

/** Only a `cloneResolver` knows the fields of a clone. Without one, its value is compared as a whole. */
const isClosed = (field: AnyFieldDefinition, clones: Clones): boolean => field.type === 'clone' && !clones

/** The fields that a field consists of. In a flexible one, that depends on the layout of the row. */
function fieldsIn(field: AnyFieldDefinition, clones: Clones, row?: Row): Fields {
  if (field.type === 'clone') return clones?.resolve(field as never) ?? []
  const { fields, layouts } = field.settings as Holder
  return fields ?? layouts?.find(({ key }) => key === row?.layoutKey)?.fields ?? []
}

/** Every field has a node, also when nobody filled it in. Those read as `null`, or as a group or list with nothing in it. */
export function withoutEmpty(fields: Fields, values: FieldValueMap, clones: Clones): FieldValueMap {
  const filled = (field: AnyFieldDefinition, value: unknown): unknown => {
    if (isClosed(field, clones)) return value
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

/**
 * The first required field that has nothing in it. A password is not kept with the values. In groups and rows it looks for the read-only ones
 * that are not given, because `validateFieldValue` asks for the others. `before` comes from `withoutEmpty`.
 *
 * A read-only field that was empty before as well, for example in a row that came back from an older version, does not count there. At the
 * top it does not count for somebody who cannot fill it in. `before` is `null` for something new.
 */
export function emptyRequired(fields: Fields, before: FieldValueMap | null, values: FieldValueMap, mayFillAll: boolean, clones: Clones, top = true): string | undefined {
  const filled = top ? withoutEmpty(fields, values, clones) : values
  for (const field of fields) {
    const { key, type } = field, is = filled[key], was = before?.[key], given = values[key]
    const isEmpty = is === undefined || (top && is === '')
    const wasEmpty = before !== null && (was === undefined || was === null || (top && was === ''))
    if (field.required && (top || field.readOnly) && type !== 'password' && isEmpty && !(field.readOnly && wasEmpty && !(top && mayFillAll))) return key
    if (given === undefined || given === null || isClosed(field, clones)) continue
    if (type === 'group' || type === 'clone') {
      const inside = emptyRequired(fieldsIn(field, clones), before && mapIn(was), mapIn(given), mayFillAll, clones, false)
      if (inside !== undefined) return `${key}.${inside}`
    } else if (HOLDS_FIELDS.has(type)) {
      for (const [index, row] of rowsIn(given).entries()) {
        const same = before && sameRow(was, row), inside = emptyRequired(fieldsIn(field, clones, row), same ? same.values : null, row.values, mayFillAll, clones, false)
        if (inside !== undefined) return `${key}.${index}.${inside}`
      }
    }
  }
  return undefined
}

export interface CurrentGroup { readonly definition: FieldGroup; readonly revision: number }

export async function currentGroups(reader: Reader, keys: readonly string[]): Promise<Map<string, CurrentGroup>> {
  if (keys.length === 0) return new Map()
  const rows = rowsOf<{ key: string; revision: number; definition: unknown }>(await reader.execute(sql`
    SELECT key, current_revision AS revision, definition FROM field_group_definitions
    WHERE active = true AND ${fieldsImportSessionIsVisible(sql`field_group_definitions.host_session_id`)}
      AND key IN (SELECT key FROM json_each(${JSON.stringify(Object.fromEntries(keys.map((key) => [key, 0])))}))`))
  return new Map(rows.map(({ key, revision, definition }) => [key, {
    definition: parseFieldGroupDefinition(typeof definition === 'string' ? JSON.parse(definition) : definition), revision: Number(revision),
  }]))
}

const rowsIn = (value: unknown): readonly Row[] => Array.isArray(value) ? value as readonly Row[] : []
const mapIn = (value: unknown): FieldValueMap => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as FieldValueMap : {}
const isSame = async (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null) || await fieldsRequestHash(left ?? null) === await fieldsRequestHash(right ?? null)
const sameRow = (rows: unknown, { rowId, layoutKey }: Row) => rowsIn(rows).find((row) => row.rowId === rowId && row.layoutKey === layoutKey)

/**
 * The read-only fields that have another value than before. In something new, such as a new row or block (`before` is `null`), they can
 * be empty or have the default of the field. Throws `capability-unavailable` for a clone with another value when there is no
 * `cloneResolver` to look into it.
 */
async function readOnlyChanges(fields: Fields, before: FieldValueMap | null, after: FieldValueMap, path: string, clones: Clones): Promise<string[]> {
  const changes: string[] = []
  for (const field of fields) {
    const is = after[field.key], at = `${path}.${field.key}`
    const was = before ? before[field.key] : is === undefined ? undefined : field.defaultValue
    if (field.readOnly) {
      if (!await isSame(was, is)) changes.push(at)
    } else if (isClosed(field, clones)) {
      if (!await isSame(was, is)) throw new FieldsLifecycleError('capability-unavailable', 'clone resolver is required to check for read-only fields', at)
    } else if (field.type === 'group' || field.type === 'clone') {
      changes.push(...await readOnlyChanges(fieldsIn(field, clones), before && mapIn(was), mapIn(is), at, clones))
    } else if (HOLDS_FIELDS.has(field.type)) {
      for (const [index, row] of rowsIn(is).entries()) {
        const old = before && sameRow(was, row)
        changes.push(...await readOnlyChanges(fieldsIn(field, clones, row), old ? old.values : null, row.values, `${at}.${index}`, clones))
      }
    }
  }
  return changes
}

export const changedReadOnly = async (...what: Parameters<typeof readOnlyChanges>): Promise<string | null> => (await readOnlyChanges(...what))[0] ?? null

/**
 * Values can be kept with an older definition, and the one of today says what is read-only. With `missing`, the fields that the older
 * one does not have come along, because leaving them out changes them too.
 */
export function asOfToday(fields: Fields, today: Fields | undefined, missing: boolean): Fields {
  if (!today) return fields
  const marked = fields.map((field) => {
    const now = today.find(({ key }) => key === field.key)
    if (!now) return field
    const own = field.settings as Holder, current = (now.type === field.type ? now.settings : {}) as Holder
    return {
      ...field, readOnly: now.readOnly === true,
      settings: {
        ...field.settings,
        ...(own.fields ? { fields: asOfToday(own.fields, current.fields, missing) } : {}),
        ...(own.layouts ? { layouts: own.layouts.map((layout) => ({ ...layout, fields: asOfToday(layout.fields, current.layouts?.find(({ key }) => key === layout.key)?.fields, missing) })) } : {}),
      },
    } as unknown as AnyFieldDefinition
  })
  return missing ? [...marked, ...today.filter(({ key }) => !fields.some((field) => field.key === key))] : marked
}

/** Whether a value of today can go into the field of a version: the field is still the same, or it had this value then, too. */
const holds = (field: AnyFieldDefinition, now: AnyFieldDefinition | undefined, then: unknown, value: unknown): boolean =>
  now?.type === field.type && (JSON.stringify(now.settings) === JSON.stringify(field.settings) || JSON.stringify(then) === JSON.stringify(value))

/**
 * The values of a version, with today's value in each read-only field. For a row or block that is gone (`today` is `null`), that is the
 * default of the field, or nothing. A clone that nobody can look into stays as it was, and `readOnlyChanges` says whether it may.
 */
function withTodays(fields: Fields, values: FieldValueMap, nowFields: Fields, today: FieldValueMap | null, clones: Clones): FieldValueMap {
  const result: Record<string, unknown> = { ...values }
  for (const field of fields) {
    const { key } = field, then = values[key], nowField = nowFields.find((each) => each.key === key), now = today?.[key]
    if (field.readOnly) {
      const kept = today ? (holds(field, nowField, then, now) ? now : undefined) : then === undefined || then === null ? undefined : field.defaultValue
      if (kept === undefined || kept === null) delete result[key]
      else result[key] = kept
    } else if (isClosed(field, clones)) {
      continue
    } else if (field.type === 'group' || field.type === 'clone') {
      const inside = withTodays(fieldsIn(field, clones), mapIn(then), nowField ? fieldsIn(nowField, clones) : [], today && mapIn(now), clones)
      if (then !== undefined || Object.keys(inside).length > 0) result[key] = inside
    } else if (HOLDS_FIELDS.has(field.type) && Array.isArray(then)) {
      result[key] = rowsIn(then).map((row) => {
        const same = today && sameRow(now, row)
        return { ...row, values: withTodays(fieldsIn(field, clones, row), row.values, nowField ? fieldsIn(nowField, clones, row) : [], same ? same.values : null, clones) }
      })
    }
  }
  return result
}

type Checks = Pick<FieldsContext, 'cloneResolver' | 'sanitizer' | 'fieldTypeRegistry'>

/** Values that were saved with older fields, as far as they fit into these. `lost` gets the places of the others. */
async function movedInto(fields: Fields, values: FieldValueMap, older: Fields, context: Checks, path: string, lost: string[]): Promise<FieldValueMap> {
  const clones = context.cloneResolver, result: Record<string, unknown> = {}
  for (const key of Object.keys(withoutEmpty(older, values, clones))) if (!fields.some((field) => field.key === key)) lost.push(`${path}.${key}`)
  for (const field of fields) {
    const value = values[field.key], before = older.find(({ key }) => key === field.key), at = `${path}.${field.key}`
    if (value === undefined || value === null || !before) continue
    if (before.type !== field.type) {
      try {
        result[field.key] = await validateFieldValue(field, value, context.fieldTypeRegistry ?? createFieldTypeRegistry(), { sanitizer: context.sanitizer, cloneResolver: clones })
      } catch (error) {
        if (!(error instanceof FieldValidationError)) throw error
        if (withoutEmpty([before], { [field.key]: value }, clones)[field.key] !== undefined) lost.push(at)
      }
    } else if (isClosed(field, clones)) {
      result[field.key] = value
    } else if (field.type === 'group' || field.type === 'clone') {
      result[field.key] = await movedInto(fieldsIn(field, clones), mapIn(value), fieldsIn(before, clones), context, at, lost)
    } else if (HOLDS_FIELDS.has(field.type)) {
      const { layouts } = field.settings as Holder, rows: Row[] = []
      for (const [index, row] of rowsIn(value).entries()) {
        if (layouts && !layouts.some(({ key }) => key === row.layoutKey)) lost.push(`${at}.${index}`)
        else rows.push({ ...row, values: await movedInto(fieldsIn(field, clones, row), row.values, fieldsIn(before, clones, row), context, `${at}.${index}`, lost) })
      }
      result[field.key] = rows
    } else result[field.key] = value
  }
  return result
}

export interface SavedValues { readonly fields: Fields; readonly values: FieldValueMap }
export interface RestoredValues {
  readonly values: FieldValueMap
  /** The fields that do not have the value of the version: read-only ones, and those that have no place in the definition that is in use now. */
  readonly kept: readonly string[]
  /** The values are for the definition that is in use now, because the one of the version has no place for today's read-only values. */
  readonly inUse: boolean
}

/**
 * For going back to a version without the right `fields.editReadOnly`: every read-only field keeps the value that it has now. `now` is
 * `null` for a block that is gone, and then its read-only fields get their default, or nothing.
 */
export async function restoreAround(version: SavedValues, now: SavedValues | null, today: Fields | undefined, path: string, context: Checks): Promise<RestoredValues> {
  const clones = context.cloneResolver, marked = (fields: Fields) => asOfToday(fields, today, false), all = (fields: Fields) => asOfToday(fields, today, true)
  const nowFields = marked(now?.fields ?? []), current = now && withoutEmpty(now.fields, now.values, clones)
  const lost: string[] = []
  let { fields } = version, values = withTodays(marked(fields), version.values, nowFields, current, clones), inUse = false
  const changed = () => changedReadOnly(all(fields), current, withoutEmpty(all(fields), values, clones), path, clones)
  if (await changed() !== null && now) {
    values = withTodays(nowFields, await movedInto(now.fields, version.values, fields, context, path, lost), nowFields, current, clones)
    fields = now.fields
    inUse = true
    await changed() // also here, a clone can have another value
  }
  const kept = await readOnlyChanges(all(fields), withoutEmpty(version.fields, version.values, clones), withoutEmpty(all(fields), values, clones), path, clones)
  return { values, kept: [...new Set([...kept, ...lost])], inUse }
}

export const inlineBlocks = (nodes: readonly BlockNode[], path = 'roots'): { block: InlineBlockNode; at: string }[] => nodes.flatMap((node, index) =>
  node.kind === 'inline' ? [{ block: node, at: `${path}.${index}` }, ...inlineBlocks(node.children ?? [], `${path}.${index}.children`)] : [])

/** The fields of each version of a group that blocks use, and the groups as they are today. */
export async function groupsOf(db: Reader, blocks: readonly { block: InlineBlockNode }[]) {
  const today = await currentGroups(db, [...new Set(blocks.flatMap(({ block }) => block.fieldGroups.map(({ groupKey }) => groupKey)))])
  const known = new Map<string, Fields>()
  return {
    today: (key: string): Fields | undefined => today.get(key)?.definition.fields,
    async fieldsOf(key: string, revision: number): Promise<Fields> {
      const name = `${key}@${revision}`, fields = known.get(name) ?? (await resolveFieldDefinitionVersion(db, key, revision)).definition.fields
      known.set(name, fields)
      return fields
    },
  }
}
const byId = (document: BlockDocument | undefined) => new Map(inlineBlocks(document?.roots ?? []).map(({ block }) => [block.id, block]))

/**
 * The same rule as in `setValues`, for the blocks of a record and the blocks in them. A block can be moved and removed, and a new one
 * starts with the defaults of its read-only fields. Whoever saves has to give a required read-only field, except where it was empty already.
 */
export async function assertReadOnlyBlocks(db: Reader, actor: Actor, next: BlockDocument, stored: BlockDocument | undefined, clones: Clones): Promise<void> {
  const mayEdit = can(actor, 'fields.editReadOnly')
  const before = byId(stored), blocks = inlineBlocks(next.roots), { today, fieldsOf } = await groupsOf(db, blocks)
  for (const { block, at } of blocks) {
    const same = before.get(block.id), old = same?.type === block.type ? same : undefined
    for (const { groupKey, definitionRevision, values } of block.fieldGroups) {
      const was = old?.fieldGroups.find((group) => group.groupKey === groupKey)
      const own = await fieldsOf(groupKey, definitionRevision), fields = asOfToday(own, today(groupKey), true)
      // `validateBlockDocument` lets these through, because it does not know what was stored.
      const lacks = (had: FieldValueMap | null) => emptyRequired(own, had, values, true, clones, false) ?? emptyRequired(asOfToday(own, today(groupKey), false), had, values, true, clones, false)
      if (mayEdit && lacks(null) === undefined) continue
      const stays = was ? withoutEmpty(await fieldsOf(groupKey, was.definitionRevision), was.values, clones) : null, missing = lacks(stays)
      if (missing !== undefined) throw new FieldsLifecycleError('validation', 'required block field is missing', `${at}.fieldGroups.${groupKey}.${missing}`)
      if (mayEdit) continue
      const changed = await changedReadOnly(fields, stays, withoutEmpty(fields, values, clones), `${at}.fieldGroups.${groupKey}`, clones)
      if (changed) throw new FieldValidationError(changed, 'is read-only')
    }
  }
}

/** `restoreAround` for the blocks of a version. A block is still there when one with its id and type is, wherever it is on the page. */
export async function restoreBlocksAround(db: Reader, version: BlockDocument, stored: BlockDocument | undefined, context: Checks): Promise<{ document: BlockDocument; kept: readonly string[] }> {
  const now = byId(stored), kept: string[] = []
  const { today, fieldsOf } = await groupsOf(db, [...inlineBlocks(version.roots), ...inlineBlocks(stored?.roots ?? [])])
  const saved = async ({ groupKey, definitionRevision, values }: BlockFieldGroupValue): Promise<SavedValues> => ({ fields: await fieldsOf(groupKey, definitionRevision), values })

  const restore = async (node: BlockNode, at: string): Promise<BlockNode> => {
    if (node.kind !== 'inline') return node
    const same = now.get(node.id), old = same?.type === node.type ? same : undefined
    const fieldGroups: BlockFieldGroupValue[] = []
    for (const group of node.fieldGroups) {
      const { groupKey } = group, current = old?.fieldGroups.find((each) => each.groupKey === groupKey)
      const result = await restoreAround(await saved(group), current ? await saved(current) : old ? { fields: [], values: {} } : null, today(groupKey), `${at}.fieldGroups.${groupKey}`, context)
      kept.push(...result.kept)
      fieldGroups.push({ groupKey, definitionRevision: result.inUse && current ? current.definitionRevision : group.definitionRevision, values: result.values })
    }
    // Groups that the block has got since. When a read-only field in them has a value, the block stays with the definition that has them.
    const added: BlockFieldGroupValue[] = [], names: string[] = []
    for (const group of old?.fieldGroups.filter(({ groupKey }) => !node.fieldGroups.some((each) => each.groupKey === groupKey)) ?? []) {
      const current = await saved(group), result = await restoreAround({ fields: current.fields, values: {} }, current, today(group.groupKey), `${at}.fieldGroups.${group.groupKey}`, context)
      names.push(...result.kept)
      added.push({ ...group, values: result.values })
    }
    // Groups that only the version has. They have no place in that definition.
    const gone = old && names.length > 0 ? node.fieldGroups.filter(({ groupKey }) => !old.fieldGroups.some((each) => each.groupKey === groupKey)) : []
    for (const group of gone) {
      const { fields, values } = await saved(group)
      names.push(...Object.keys(withoutEmpty(fields, values, context.cloneResolver)).map((key) => `${at}.fieldGroups.${group.groupKey}.${key}`))
    }
    kept.push(...names)
    const children = node.children && await restoreAll(node.children, `${at}.children`)
    return {
      ...node, ...(children ? { children } : {}),
      ...(old && names.length > 0
        ? { blockDefinitionRevision: old.blockDefinitionRevision, fieldGroups: [...fieldGroups.filter(({ groupKey }) => old.fieldGroups.some((each) => each.groupKey === groupKey)), ...added] }
        : { fieldGroups }),
    }
  }
  const restoreAll = async (nodes: readonly BlockNode[], path: string): Promise<BlockNode[]> => {
    const restored: BlockNode[] = []
    for (const [index, node] of nodes.entries()) restored.push(await restore(node, `${path}.${index}`))
    return restored
  }
  const document: BlockDocument = { version: 1, roots: await restoreAll(version.roots, 'roots') }
  return { document, kept: [...new Set(kept)] }
}
