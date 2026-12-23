import { is, SQL, sql } from 'drizzle-orm'
import { CommentValidationError } from './errors.js'

/** Checks the host's condition, because one that is dropped silently would show too much. */
export function scopeCondition(scope: unknown): SQL {
  if (!is(scope, SQL) || scope.queryChunks.length === 0) {
    throw new CommentValidationError('scope', 'must be a trusted SQL predicate')
  }
  return sql`(${scope})`
}
