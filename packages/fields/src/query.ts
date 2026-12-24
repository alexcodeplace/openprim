import { sql, type SQL } from 'drizzle-orm'
import { isD1Client } from '@openprim/db/locking'
import { fieldsImportSessionIsVisible } from './definitions.js'
import { FieldValidationError } from './errors.js'
import { assertOldFieldsMoved } from './migrations/old-tables.js'
import type { EntityId, EntityType, Facet } from './model.js'
import { rowsOf, type FieldsDb } from './one-write.js'

const DEFAULT_LIMIT = 5_000
const HARD_MAX = 50_000
// Facet count is attacker-controllable (storefront filter params, §8.2). Each facet is one
// subquery → unbounded facets = planner-blowup DoS. Cap fail-loud at the boundary.
const MAX_FACETS = 32
// IN-list elements are equally attacker-controllable → unbounded list = PG bind-param-ceiling
// DoS (same class as MAX_FACETS). Cap fail-loud rather than fail opaque at the driver's limit.
const MAX_IN_LIST = 256

/**
 * The ids of all records whose values fit every facet, for example for the filters of a shop. `capped` means that there are more
 * than the limit, so don't show the result as complete then.
 *
 * A facet looks at the fields of a group itself, not at those inside a repeater or a group in it. Facets often come from
 * visitors, so every value is bound as a parameter.
 */
export async function queryEntities(
  db: FieldsDb,
  q: { entityType: EntityType; facets: Facet[]; limit?: number },
): Promise<{ entityIds: EntityId[]; capped: boolean }> {
  const limit = Math.min(q.limit ?? DEFAULT_LIMIT, HARD_MAX)
  if (q.facets.length > MAX_FACETS) {
    throw new FieldValidationError('facets', `too many facets: ${q.facets.length} (max ${MAX_FACETS})`)
  }
  const conditions = q.facets.map(facetCondition)
  if (conditions.length === 0 || conditions.includes(null)) return { entityIds: [], capped: false }

  await assertOldFieldsMoved(db, db, isD1Client(db))
  const [first, ...others] = conditions as SQL[]
  const visible = fieldsImportSessionIsVisible(sql`node.host_session_id`)
  const result = await db.execute(sql`SELECT DISTINCT candidate.entity_id AS "entityId" FROM field_value_nodes AS candidate
    WHERE candidate.entity_type = ${q.entityType}
      AND EXISTS (SELECT 1 FROM field_value_nodes AS node WHERE node.node_id = candidate.node_id AND node.parent_node_id IS NULL AND ${visible} AND ${first})
      ${sql.join(others.map((condition) => sql`AND EXISTS (SELECT 1 FROM field_value_nodes AS node WHERE node.entity_type = candidate.entity_type
        AND node.entity_id = candidate.entity_id AND node.parent_node_id IS NULL AND ${visible} AND ${condition})`), sql` `)}
    ORDER BY candidate.entity_id LIMIT ${limit + 1}`)
  const ids = rowsOf<{ entityId: string }>(result).map((row) => row.entityId)
  return { entityIds: ids.slice(0, limit), capped: ids.length > limit }
}

/** Null when no record can fit, such as "more than" on something that is not a number. */
function facetCondition(facet: Facet): SQL | null {
  const field = sql`node.field_key = ${facet.field}`
  const number = sql`CAST(node.value_number AS numeric)`

  if (facet.op === 'has-ref') {
    // Relations are stored as JSON with sorted keys. The second and third form are those of the older tables.
    const now = JSON.stringify({ entityType: facet.refType, id: facet.refId })
    const before = `"entityId":${JSON.stringify(facet.refId)},"entityType":${JSON.stringify(facet.refType)}`
    return sql`${field} AND (${contains(sql`node.value_json`, now.slice(0, -1))} OR ${contains(sql`node.value_ref`, before)}
      OR ${contains(sql`node.value_json`, JSON.stringify(before).slice(1, -1))})`
  }
  if (facet.op === 'between') {
    return Number.isFinite(facet.min) && Number.isFinite(facet.max) ? sql`${field} AND ${number} BETWEEN ${facet.min} AND ${facet.max}` : null
  }
  if (facet.op === 'in' || (facet.op === 'eq' && typeof facet.value === 'string')) {
    const list = (Array.isArray(facet.value) ? facet.value : [facet.value]).map(String)
    if (list.length === 0) return null
    if (list.length > MAX_IN_LIST) {
      throw new FieldValidationError('facet.value', `IN-list too long: ${list.length} (max ${MAX_IN_LIST})`)
    }
    // One bound value for all of them, because D1 takes a hundred per query.
    const keys = (values: readonly string[]) => JSON.stringify(Object.fromEntries(values.map((value) => [value, 0])))
    return sql`${field} AND (node.value_text IN (SELECT key FROM json_each(${keys(list)}))
      OR EXISTS (SELECT 1 FROM json_each(${keys(list.map((value) => JSON.stringify(value)))}) AS choice
        WHERE (node.value_json LIKE '["%' AND ${contains(sql`node.value_json`, sql`choice.key`)})
          OR ${contains(sql`node.value_json`, sql`('"value":' || choice.key || '}')`)}))`
  }
  if (typeof facet.value !== 'number' || !Number.isFinite(facet.value)) return null
  return sql`${field} AND ${number} ${NUMERIC_CMP[facet.op]} ${facet.value}`
}

/** Whether a text has this part. Written so that both databases know it. */
const contains = (text: SQL, part: SQL | string): SQL => sql`length(replace(${text}, ${part}, '')) < length(${text})`

// Comparison operators are a fixed internal lookup (never derived from input) → safe as raw.
const NUMERIC_CMP = {
  eq: sql.raw('='),
  lt: sql.raw('<'),
  lte: sql.raw('<='),
  gt: sql.raw('>'),
  gte: sql.raw('>='),
} as const
