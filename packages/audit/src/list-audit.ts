import { and, desc, eq, gte, lt, lte, or, sql, type SQLWrapper } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import { decodeCursor, encodeCursor } from './cursor.js'
import { auditLog } from './schema.js'
import type { AuditSchema } from './schema.js'
import type { AuditRecord, ListAuditFilter, ListAuditResult } from './types.js'

function toAuditRecord(row: typeof auditLog.$inferSelect): AuditRecord {
  return {
    id: row.id,
    actorId: row.actorId,
    actorType: row.actorType,
    actorLabel: row.actorLabel,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    metadata: row.metadata,
    ip: row.ip,
    tenantId: row.tenantId,
    createdAt: row.createdAt,
  }
}

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200

/** Clamp untrusted `limit`: non-finite → default; else trunc into [1, MAX_LIMIT]. */
function clampLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_LIMIT
  return Math.min(Math.max(Math.trunc(value), 1), MAX_LIMIT)
}

/** Reject an Invalid Date at the boundary rather than emit a cryptic driver RangeError. */
function assertValidDate(value: Date, field: string): void {
  if (Number.isNaN(value.getTime())) {
    throw new RangeError(`listAudit: filter.${field} is not a valid Date`)
  }
}

/** Whether the text is part of the column, in upper or lower case. Postgres and D1 both have these functions. */
function contains(column: SQLWrapper, text: string) {
  return sql`replace(lower(${column}), lower(${text}), '') <> lower(${column})`
}

function buildFilterConditions(filter: ListAuditFilter) {
  const conditions = []
  // A filter that nobody reads would give the entries of everybody.
  if ('tenant' in filter || 'actor' in filter) throw new TypeError('listAudit: the filters are called tenantId and actorId')

  if (filter.allTenants !== undefined && (filter.allTenants !== true || filter.tenantId !== undefined)) {
    throw new TypeError('listAudit: allTenants is true or left out, and does not go together with tenantId')
  }

  if (filter.tenantId !== undefined) {
    conditions.push(eq(auditLog.tenantId, filter.tenantId))
  }
  if (filter.actorId !== undefined) {
    conditions.push(eq(auditLog.actorId, filter.actorId))
  }
  if (filter.entityType !== undefined) {
    conditions.push(eq(auditLog.entityType, filter.entityType))
  }
  if (filter.entityId !== undefined) {
    conditions.push(eq(auditLog.entityId, filter.entityId))
  }
  if (filter.action !== undefined) {
    conditions.push(eq(auditLog.action, filter.action))
  }
  if (filter.from !== undefined) {
    assertValidDate(filter.from, 'from')
    conditions.push(gte(auditLog.createdAt, filter.from))
  }
  if (filter.to !== undefined) {
    assertValidDate(filter.to, 'to')
    conditions.push(lte(auditLog.createdAt, filter.to))
  }
  if (filter.q) {
    conditions.push(
      or(contains(auditLog.action, filter.q), contains(auditLog.entityType, filter.q), contains(auditLog.actorLabel, filter.q))!,
    )
  }
  if (filter.cursor !== undefined) {
    const cursor = decodeCursor(filter.cursor)
    const cursorCreatedAt = new Date(cursor.createdAt)
    conditions.push(
      or(
        lt(auditLog.createdAt, cursorCreatedAt),
        and(eq(auditLog.createdAt, cursorCreatedAt), lt(auditLog.id, cursor.id)),
      )!,
    )
  }

  return conditions
}

/**
 * The entries of one customer or team, newest first, page by page. Say whose they are with `tenantId`, or `allTenants: true` for those of
 * everybody.
 */
export async function listAudit<S extends AuditSchema>(
  db: PortableQuerier<S>,
  filter: ListAuditFilter & ({ tenantId: string } | { allTenants: true }),
): Promise<ListAuditResult>
/**
 * @deprecated **This gives the entries of ALL your customers when `filter` has no `tenantId`,** also when it is `undefined` by mistake. Pass
 * `tenantId`, or `allTenants: true` when you mean it. It still works as before.
 */
export async function listAudit<S extends AuditSchema>(db: PortableQuerier<S>, filter?: ListAuditFilter): Promise<ListAuditResult>
export async function listAudit<S extends AuditSchema>(
  db: PortableQuerier<S>,
  filter: ListAuditFilter = {},
): Promise<ListAuditResult> {
  const limit = clampLimit(filter.limit)
  const conditions = buildFilterConditions(filter)
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined

  const rows = await (db as Querier<S>)
    .select()
    .from(auditLog)
    .where(whereClause)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit + 1)

  if (rows.length <= limit) {
    return {
      items: rows.map(toAuditRecord),
      nextCursor: null,
    }
  }

  const kept = rows.slice(0, limit)
  const last = kept[kept.length - 1]!

  return {
    items: kept.map(toAuditRecord),
    nextCursor: encodeCursor({ createdAt: last.createdAt, id: last.id }),
  }
}
