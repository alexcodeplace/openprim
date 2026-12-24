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
  CommentModerationError,
  InvalidCursorError,
  isCommentError,
} from './errors.js'

// Schema + DDL
export { pushSchema } from './migrate.js'
export { comments, commentsD1Sql, commentsSchema, commentsTableSql, type CommentsDb, type CommentsSchema } from './schema.js'
