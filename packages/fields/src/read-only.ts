import { sql } from 'drizzle-orm'
import { can, type Actor } from '@openprim/util/actor'
import type { BlockDocument, BlockNode, InlineBlockNode } from './blocks.js'
import { fieldsRequestHash } from './definition-lifecycle.js'
import { fieldsImportSessionIsVisible, resolveFieldDefinitionVersion } from './definitions.js'
import { FieldValidationError } from './errors.js'
import { rowsOf, type Reader } from './one-write.js'
import { parseFieldGroupDefinition, type AnyFieldDefinition, type FieldGroup, type FlexibleLayout } from './schema.js'
import type { CloneDefinitionResolver, FieldValueMap, FlexibleRow, RepeaterRow } from './values.js'

type Fields = readonly AnyFieldDefinition[]
type Clones = CloneDefinitionResolver | undefined
type Row = RepeaterRow & Partial<Pick<FlexibleRow, 'layoutKey'>>
type Holder = { fields?: Fields; layouts?: readonly FlexibleLayout[] }

const HOLDS_FIELDS: ReadonlySet<string> = new Set(['group', 'clone', 'repeater', 'flexible'])

/** The fields that a field consists of. In a flexible one, that depends on the layout of the row. */
function fieldsIn(field: AnyFieldDefinition, clones: Clones, row?: Row): Fields {
  if (field.type === 'clone') return clones?.resolve(field as never) ?? []
  const { fields, layouts } = field.settings as Holder
  return fields ?? layouts?.find(({ key }) => key === row?.layoutKey)?.fields ?? []
}

/** Every field has a node, also when nobody filled it in. Those read as `null`, or as a group or list with nothing in it. */
export function withoutEmpty(fields: Fields, values: FieldValueMap, clones: Clones): FieldValueMap {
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

/** The first required field that has nothing in it, after `withoutEmpty`. A password is not kept with the values. */
export const emptyRequired = (fields: Fields, filled: FieldValueMap): string | undefined =>
  fields.find(({ key, required, type }) => required && type !== 'password' && (filled[key] === undefined || filled[key] === ''))?.key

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
const sameRow = (rows: unknown, { rowId, layoutKey }: Row) => rowsIn(rows).find((row) => row.rowId === rowId && row.layoutKey === layoutKey)

/**
 * The first read-only field that has another value than before. In something new, such as a new row or block (`before` is `null`), it can
 * be empty or have the default of the field.
 */
export async function changedReadOnly(fields: Fields, before: FieldValueMap | null, after: FieldValueMap, path: string, clones: Clones): Promise<string | null> {
  for (const field of fields) {
    const is = after[field.key], at = `${path}.${field.key}`
    const was = before ? before[field.key] : is === undefined ? undefined : field.defaultValue
    if (field.readOnly) {
      if (await fieldsRequestHash(was ?? null) !== await fieldsRequestHash(is ?? null)) return at
      continue
    }
    if (!HOLDS_FIELDS.has(field.type)) continue
    if (field.type === 'group' || field.type === 'clone') {
      const changed = await changedReadOnly(fieldsIn(field, clones), before && mapIn(was), mapIn(is), at, clones)
      if (changed) return changed
      continue
    }
    for (const [index, row] of rowsIn(is).entries()) {
      const old = before && sameRow(was, row)
      const changed = await changedReadOnly(fieldsIn(field, clones, row), old ? old.values : null, row.values, `${at}.${index}`, clones)
      if (changed) return changed
    }
  }
  return null
}

/**
 * Values can be kept with an older definition, and the one of today says what is read-only. With `missing`, the fields that the older
 * one does not have come along, because leaving them out changes them too.
 */
function asOfToday(fields: Fields, today: Fields | undefined, missing: boolean): Fields {
  if (!today) return fields
  const marked = fields.map((field) => {
    const now = today.find(({ key }) => key === field.key)
    if (!now) return field
    const own = field.settings as Holder, current = (now.type === field.type ? now.settings : {}) as Holder
    return {
      ...field, readOnly: now.readOnly === true && (missing || now.type === field.type),
      settings: {
        ...field.settings,
        ...(own.fields ? { fields: asOfToday(own.fields, current.fields, missing) } : {}),
        ...(own.layouts ? { layouts: own.layouts.map((layout) => ({ ...layout, fields: asOfToday(layout.fields, current.layouts?.find(({ key }) => key === layout.key)?.fields, missing) })) } : {}),
      },
    } as unknown as AnyFieldDefinition
  })
  return missing ? [...marked, ...today.filter(({ key }) => !fields.some((field) => field.key === key))] : marked
}

/** The values of a version, with today's value in each read-only field that was empty then. */
function withTodays(fields: Fields, values: FieldValueMap, today: FieldValueMap, clones: Clones): FieldValueMap {
  const kept: Record<string, unknown> = { ...values }
  for (const field of fields) {
    const then = values[field.key], now = today[field.key]
    if (now === undefined || now === null) continue
    if (field.readOnly) kept[field.key] = then ?? now
    else if (field.type === 'group' || field.type === 'clone') kept[field.key] = withTodays(fieldsIn(field, clones), mapIn(then), mapIn(now), clones)
    else if (field.type === 'repeater' || field.type === 'flexible') {
      kept[field.key] = rowsIn(then).map((row) => {
        const same = sameRow(now, row)
        return same ? { ...row, values: withTodays(fieldsIn(field, clones, row), row.values, same.values, clones) } : row
      })
    }
  }
  return kept
}

/**
 * For going back to a version without the right `fields.editReadOnly`: a read-only field that was empty then keeps today's value, and
 * another value than today's is refused, as in `setValues`.
 */
export async function restorable(
  group: { key: string; fields: Fields; today: Fields | undefined }, values: FieldValueMap, now: { fields: Fields; values: FieldValueMap } | undefined, clones: Clones,
): Promise<FieldValueMap> {
  const current = now ? withoutEmpty(now.fields, now.values, clones) : {}
  const kept = withTodays(asOfToday(group.fields, group.today, false), values, current, clones), all = asOfToday(group.fields, group.today, true)
  const changed = await changedReadOnly(all, current, withoutEmpty(all, kept, clones), group.key, clones)
  if (changed) throw new FieldValidationError(changed, 'is read-only')
  return kept
}

export const inlineBlocks = (nodes: readonly BlockNode[], path = 'roots'): { block: InlineBlockNode; at: string }[] => nodes.flatMap((node, index) =>
  node.kind === 'inline' ? [{ block: node, at: `${path}.${index}` }, ...inlineBlocks(node.children ?? [], `${path}.${index}.children`)] : [])

/**
 * The same rule as in `setValues`, for the blocks of a record and the blocks in them. A block can be moved and removed, and a new one
 * starts with the defaults of its read-only fields.
 */
export async function assertReadOnlyBlocks(db: Reader, actor: Actor, next: BlockDocument, stored: BlockDocument | undefined, clones: Clones): Promise<void> {
  if (can(actor, 'fields.editReadOnly')) return
  const before = new Map(inlineBlocks(stored?.roots ?? []).map(({ block }) => [block.id, block])), blocks = inlineBlocks(next.roots)
  const today = await currentGroups(db, [...new Set(blocks.flatMap(({ block }) => block.fieldGroups.map(({ groupKey }) => groupKey)))])
  const known = new Map<string, Fields>()
  const fieldsOf = async (key: string, revision: number): Promise<Fields> => {
    const name = `${key}@${revision}`, fields = known.get(name) ?? (await resolveFieldDefinitionVersion(db, key, revision)).definition.fields
    known.set(name, fields)
    return fields
  }
  for (const { block, at } of blocks) {
    const same = before.get(block.id), old = same?.type === block.type ? same : undefined
    for (const { groupKey, definitionRevision, values } of block.fieldGroups) {
      const was = old?.fieldGroups.find((group) => group.groupKey === groupKey)
      const fields = asOfToday(await fieldsOf(groupKey, definitionRevision), today.get(groupKey)?.definition.fields, true)
      const stays = was ? withoutEmpty(await fieldsOf(groupKey, was.definitionRevision), was.values, clones) : null
      const changed = await changedReadOnly(fields, stays, withoutEmpty(fields, values, clones), `${at}.fieldGroups.${groupKey}`, clones)
      if (changed) throw new FieldValidationError(changed, 'is read-only')
    }
  }
}
