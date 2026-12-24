import { sql, type SQLWrapper } from 'drizzle-orm'
import type { BlockDocument, BlockNode, InlineBlockNode } from './blocks.js'
import { FieldsLifecycleError, fieldsRequestHash } from './definition-lifecycle.js'
import { resolveFieldDefinitionVersion } from './definitions.js'
import { FieldValidationError } from './errors.js'
import type { AnyFieldDefinition, FlexibleLayout } from './schema.js'
import type { FieldsContext, FieldsPrincipal } from './types.js'
import type { FieldValueMap, FlexibleRow, RepeaterRow } from './values.js'

type Fields = readonly AnyFieldDefinition[]
type Clones = FieldsContext['cloneResolver']
type Row = RepeaterRow & Partial<Pick<FlexibleRow, 'layoutKey'>>
type Holder = { fields?: Fields; layouts?: readonly FlexibleLayout[] }
interface Reader { execute(query: SQLWrapper): Promise<unknown> }

const HOLDS_FIELDS: ReadonlySet<string> = new Set(['group', 'clone', 'repeater', 'flexible'])

/** Your own code has `system`. Everybody else needs the right. */
export const mayEditReadOnly = ({ system, capabilities }: FieldsPrincipal): boolean => system === true || capabilities.has('fields.editReadOnly')

/** The fields that a field consists of. In a flexible one, that depends on the layout of the row. */
function fieldsIn(field: AnyFieldDefinition, clones: Clones, row?: Row): Fields {
  if (field.type === 'clone') return clones?.resolve(field) ?? []
  const { fields, layouts } = field.settings as Holder
  return fields ?? layouts?.find(({ key }) => key === row?.layoutKey)?.fields ?? []
}

/** A field that nobody filled in can be missing, `null`, or a group or list with nothing in it. Here they are all missing. */
export function withoutEmpty(fields: Fields, values: FieldValueMap, clones: Clones): FieldValueMap {
  const filled = (field: AnyFieldDefinition, value: unknown): unknown => {
    if (field.type === 'clone' && !clones) return value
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

const rowsIn = (value: unknown): readonly Row[] => Array.isArray(value) ? value as readonly Row[] : []
const mapIn = (value: unknown): FieldValueMap => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as FieldValueMap : {}
const isSame = async (left: unknown, right: unknown) => await fieldsRequestHash(left ?? null) === await fieldsRequestHash(right ?? null)

/**
 * The first read-only field that has another value than before. In something new, such as a new row or block (`before` is `null`), it
 * can be empty or have the default of the field.
 */
export async function changedReadOnly(fields: Fields, before: FieldValueMap | null, after: FieldValueMap, path: string, clones: Clones): Promise<string | null> {
  for (const field of fields) {
    const is = after[field.key], at = `${path}.${field.key}`
    const was = before ? before[field.key] : is === undefined ? undefined : field.defaultValue
    if (field.readOnly) {
      if (!await isSame(was, is)) return at
    } else if (field.type === 'clone' && !clones) {
      if (!await isSame(was, is)) throw new FieldsLifecycleError('capability-unavailable', 'clone resolver is required to check for read-only fields', at)
    } else if (field.type === 'group' || field.type === 'clone') {
      const changed = await changedReadOnly(fieldsIn(field, clones), before && mapIn(was), mapIn(is), at, clones)
      if (changed) return changed
    } else if (HOLDS_FIELDS.has(field.type)) {
      for (const [index, row] of rowsIn(is).entries()) {
        const old = before && rowsIn(was).find(({ rowId, layoutKey }) => rowId === row.rowId && layoutKey === row.layoutKey)
        const changed = await changedReadOnly(fieldsIn(field, clones, row), old ? old.values : null, row.values, `${at}.${index}`, clones)
        if (changed) return changed
      }
    }
  }
  return null
}

/**
 * Values can be kept with an older definition, and the one of today says what is read-only. The fields that the older one does not have
 * come along, because leaving them out changes them too.
 */
function asOfToday(fields: Fields, today: Fields | undefined): Fields {
  if (!today) return fields
  const marked = fields.map((field) => {
    const now = today.find(({ key }) => key === field.key)
    if (!now) return field
    const own = field.settings as Holder, current = (now.type === field.type ? now.settings : {}) as Holder
    return {
      ...field, readOnly: now.readOnly === true,
      settings: {
        ...field.settings,
        ...(own.fields ? { fields: asOfToday(own.fields, current.fields) } : {}),
        ...(own.layouts ? { layouts: own.layouts.map((layout) => ({ ...layout, fields: asOfToday(layout.fields, current.layouts?.find(({ key }) => key === layout.key)?.fields) })) } : {}),
      },
    } as unknown as AnyFieldDefinition
  })
  return [...marked, ...today.filter(({ key }) => !fields.some((field) => field.key === key))]
}

/** The groups as they are today, and the fields of each version. `versions` reads what never changes. */
async function definitionsOf(db: Reader, versions: Reader, keys: readonly string[]) {
  const known = new Map<string, Fields>(), today = new Map<string, Fields>()
  const fieldsOf = async (key: string, revision: number): Promise<Fields> => {
    const name = `${key}@${revision}`, fields = known.get(name) ?? (await resolveFieldDefinitionVersion(versions, key, revision)).definition.fields
    known.set(name, fields)
    return fields
  }
  if (keys.length > 0) {
    const result = await db.execute(sql`SELECT key, current_revision AS revision FROM field_group_definitions
      WHERE key IN (SELECT key FROM json_each(${JSON.stringify(Object.fromEntries(keys.map((key) => [key, 0])))}))`)
    const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as readonly { key: string; revision: number | string }[]
    for (const { key, revision } of rows) today.set(key, await fieldsOf(key, Number(revision)))
  }
  return { today, fieldsOf }
}

export interface GroupValues { readonly definitionVersions: Readonly<Record<string, number>>; readonly values: Readonly<Record<string, unknown>> }

/** Refuses other values in read-only fields. A field, or a whole group, that is not in `next` any more counts as a change, too. */
export async function assertReadOnlyValues(
  db: Reader, versions: Reader, { principal, cloneResolver: clones }: Pick<FieldsContext, 'cloneResolver'> & { principal: FieldsPrincipal },
  before: GroupValues, next: GroupValues,
): Promise<void> {
  if (mayEditReadOnly(principal)) return
  const keys = [...new Set([before, next].flatMap(({ definitionVersions }) => Object.keys(definitionVersions)))].sort()
  const { today, fieldsOf } = await definitionsOf(db, versions, keys)
  for (const key of keys) {
    const [old, own] = await Promise.all([before, next].map(async ({ definitionVersions }) => definitionVersions[key] === undefined ? undefined : fieldsOf(key, definitionVersions[key])))
    const fields = asOfToday(own ?? [], today.get(key) ?? old)
    const changed = await changedReadOnly(fields, withoutEmpty(old ?? [], mapIn(before.values[key]), clones), withoutEmpty(fields, mapIn(next.values[key]), clones), key, clones)
    if (changed) throw new FieldValidationError(changed, 'is read-only')
  }
}

const inlineBlocks = (nodes: readonly BlockNode[], path = 'roots'): { block: InlineBlockNode; at: string }[] => nodes.flatMap((node, index) =>
  node.kind === 'inline' ? [{ block: node, at: `${path}.${index}` }, ...inlineBlocks(node.children ?? [], `${path}.${index}.children`)] : [])

/**
 * The same for the blocks of a record and the blocks in them. A block can be moved and removed, and a new one starts with the defaults of
 * its read-only fields, or without them.
 */
export async function assertReadOnlyBlocks(
  db: Reader, versions: Reader, { principal, cloneResolver: clones }: Pick<FieldsContext, 'cloneResolver'> & { principal: FieldsPrincipal },
  before: BlockDocument | undefined, next: BlockDocument,
): Promise<void> {
  if (mayEditReadOnly(principal)) return
  const known = new Map(inlineBlocks(before?.roots ?? []).map(({ block }) => [block.id, block])), blocks = inlineBlocks(next.roots)
  const { today, fieldsOf } = await definitionsOf(db, versions, [...new Set(blocks.flatMap(({ block }) => block.fieldGroups.map(({ groupKey }) => groupKey)))])
  for (const { block, at } of blocks) {
    const same = known.get(block.id), old = same?.type === block.type ? same : undefined
    for (const { groupKey, definitionRevision, values } of block.fieldGroups) {
      const was = old?.fieldGroups.find((group) => group.groupKey === groupKey), oldFields = was && await fieldsOf(groupKey, was.definitionRevision)
      const fields = asOfToday(await fieldsOf(groupKey, definitionRevision), today.get(groupKey) ?? oldFields)
      const changed = await changedReadOnly(fields, was && oldFields ? withoutEmpty(oldFields, was.values, clones) : null, withoutEmpty(fields, values, clones), `${at}.fieldGroups.${groupKey}`, clones)
      if (changed) throw new FieldValidationError(changed, 'is read-only')
    }
  }
}
