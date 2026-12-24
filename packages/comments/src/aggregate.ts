import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { Actor } from '@openprim/util/actor'
import { mayModerate } from './authz.js'
import { CommentValidationError } from './errors.js'
import { MAX_BODY_LEN, validateTarget } from './model.js'
import { comments } from './schema.js'
import { scopeCondition } from './scope.js'
import type { CommentOptions, CommentTarget } from './types.js'

export interface CommentAggregate {
  published: number
  pending: number
  total: number
}

export interface CommentAggregateDatabase {
  execute(query: SQLWrapper): PromiseLike<unknown>
}

export type CommentAggregateOptions = CommentOptions & {
  /** Trusted host SQL authorizing target access over the comments table. */
  scope: SQL
}

export interface CommentAggregateSubquery {
  query: SQL
  alias: 'comment_aggregates'
  columns: {
    readonly targetId: 'target_id'
    readonly published: 'published_count'
    readonly pending: 'pending_count'
    readonly total: 'total_count'
  }
}

const MAX_TARGETS = 100
const invalidIdentifierCharacters = /[\u0000\uD800-\uDFFF]/u
const columns = Object.freeze({
  targetId: 'target_id',
  published: 'published_count',
  pending: 'pending_count',
  total: 'total_count',
})
const countColumns = sql`
  COUNT(CASE WHEN ${comments.status} = 'published' THEN 1 END) AS ${sql.identifier(columns.published)},
  COUNT(CASE WHEN ${comments.status} = 'pending' THEN 1 END) AS ${sql.identifier(columns.pending)},
  COUNT(*) AS ${sql.identifier(columns.total)}
`

function assertSqlIdentifierText(value: string, field: string): void {
  if (invalidIdentifierCharacters.test(value)) {
    throw new CommentValidationError(field, 'must be valid Unicode text without NUL')
  }
}

/** Key used to look up one exact target pair in a batch result. */
export function commentAggregateKey(target: CommentTarget): string {
  validateTarget(target)
  assertSqlIdentifierText(target.type, 'target.type')
  assertSqlIdentifierText(target.id, 'target.id')
  return JSON.stringify([target.type, target.id])
}

function aggregateVisibility(actor: Actor | null, opts: CommentAggregateOptions): SQL {
  const scope = scopeCondition(opts?.scope)
  const statuses = mayModerate(actor)
    ? sql`${comments.status} IN ('published', 'pending')`
    : sql`${comments.status} = 'published'`
  return sql`${scope} AND ${statuses}`
}

function normalizeCount(value: unknown): number {
  const count = typeof value === 'bigint' || (typeof value === 'string' && /^[0-9]+$/.test(value))
    ? Number(value)
    : value
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new CommentValidationError('aggregate', 'database returned an invalid count')
  }
  return count
}

/**
 * Count comments for at most 100 host-supplied target pairs in one read.
 * Scope-denied and absent targets receive the same zero result.
 */
export async function countCommentsByTargets(
  db: CommentAggregateDatabase,
  actor: Actor | null,
  targets: readonly CommentTarget[],
  opts: CommentAggregateOptions,
): Promise<Record<string, CommentAggregate>> {
  const visibility = aggregateVisibility(actor, opts)
  if (!Array.isArray(targets) || targets.length > MAX_TARGETS) {
    throw new CommentValidationError('targets', `must be an array of up to ${MAX_TARGETS} targets`)
  }

  const result: Record<string, CommentAggregate> = {}
  if (targets.length === 0) return result

  const targetsByType = new Map<string, Record<string, true>>()
  for (const target of targets) {
    const key = commentAggregateKey(target)
    result[key] = { published: 0, pending: 0, total: 0 }
    let ids = targetsByType.get(target.type)
    if (!ids) {
      ids = Object.create(null) as Record<string, true>
      targetsByType.set(target.type, ids)
    }
    ids[target.id] = true
  }

  // Both engines expose object keys through json_each. One JSON binding keeps a
  // full 100-target page below D1's parameter limit and preserves exact pairs.
  const targetJson = JSON.stringify(Object.fromEntries(targetsByType))
  const response = await db.execute(sql`
    SELECT ${comments.targetType} AS target_type, ${comments.targetId} AS target_id, ${countColumns}
    FROM ${comments}
    WHERE (${comments.targetType}, ${comments.targetId}) IN (
      SELECT requested_type.key, requested_id.key
      FROM json_each(${targetJson}) AS requested_type
      CROSS JOIN json_each(requested_type.value) AS requested_id
    ) AND ${visibility}
    GROUP BY ${comments.targetType}, ${comments.targetId}
  `)
  const rows: unknown = Array.isArray(response) ? response : (response as { rows?: unknown } | null)?.rows
  if (!Array.isArray(rows)) {
    throw new CommentValidationError('aggregate', 'database returned an invalid row set')
  }
  for (const row of rows as unknown[]) {
    if (typeof row !== 'object' || row === null) {
      throw new CommentValidationError('aggregate', 'database returned an invalid row')
    }
    const fields = row as Record<string, unknown>
    const key = JSON.stringify([fields.target_type, fields.target_id])
    if (!Object.hasOwn(result, key)) {
      throw new CommentValidationError('aggregate', 'database returned an unexpected target')
    }
    result[key] = {
      published: normalizeCount(fields[columns.published]),
      pending: normalizeCount(fields[columns.pending]),
      total: normalizeCount(fields[columns.total]),
    }
  }
  return result
}

/**
 * Group one target type for joining against the host's authorized target query.
 * Left join by target ID and coalesce missing counts to zero before ordering.
 */
export function buildCommentAggregateSubquery(
  targetType: string,
  actor: Actor | null,
  opts: CommentAggregateOptions,
): CommentAggregateSubquery {
  if (typeof targetType !== 'string' || !targetType.trim() || targetType.length > MAX_BODY_LEN) {
    throw new CommentValidationError('targetType', 'must be a non-empty bounded string')
  }
  assertSqlIdentifierText(targetType, 'targetType')
  const visibility = aggregateVisibility(actor, opts)
  return {
    query: sql`
      SELECT ${comments.targetId} AS ${sql.identifier(columns.targetId)}, ${countColumns}
      FROM ${comments}
      WHERE ${comments.targetType} = ${targetType} AND ${visibility}
      GROUP BY ${comments.targetId}
    `,
    alias: 'comment_aggregates',
    columns,
  }
}
