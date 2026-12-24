// Verbs
export { list, listForModeration, getById, post, edit, setStatus, remove, removeTarget, count } from './store.js'
export {
  buildCommentAggregateSubquery,
  commentAggregateKey,
  countCommentsByTargets,
  type CommentAggregate,
  type CommentAggregateDatabase,
  type CommentAggregateOptions,
  type CommentAggregateSubquery,
} from './aggregate.js'

// Types
export type {
  CommentTarget,
  CommentAuthor,
  CommentStatus,
  Comment,
  CommentInput,
  Sanitize,
  Actor,
  EntityRef,
  ListQuery,
  Page,
  StoreOpts,
} from './types.js'

// Errors
export {
  CommentValidationError,
  CommentNotFoundError,
  CommentAuthzError,
  CommentSanitizationError,
  CommentModerationConflictError,
  InvalidCursorError,
  isCommentError,
} from './errors.js'

// Schema + DDL
export { pushSchema } from './migrate.js'
export { comments, commentsD1Sql, commentsSchema, commentsTableSql, type CommentsDb, type CommentsSchema } from './schema.js'

// Model
export { normalizeCommentInput, MAX_BODY_LEN } from './model.js'

// Authz helpers
export { assertCanModify, assertCanModerate } from './authz.js'

// Cursor utilities (useful for host adapter testing)
export { encodeCursor, decodeCursor, clampLimit, type Keyset, type ClampLimitOptions } from './cursor.js'
