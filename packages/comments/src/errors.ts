/** Bad target / parent / author / body — carry field + detail (coding-standard §4). */
export class CommentValidationError extends Error {
  get publicError() { return { code: 'COMMENT_VALIDATION', status: 422 } }
  override readonly name = 'CommentValidationError'
  readonly code = 'COMMENT_VALIDATION' as const

  constructor(
    readonly field: string,
    readonly detail: string,
  ) {
    super(`comment validation failed: ${field} — ${detail}`)
  }
}

/** No row found for the given id. */
export class CommentNotFoundError extends Error {
  get publicError() { return { code: 'COMMENT_NOT_FOUND', status: 404 } }
  override readonly name = 'CommentNotFoundError'
  readonly code = 'COMMENT_NOT_FOUND' as const

  constructor(readonly selector: string) {
    super(`comment not found: ${selector}`)
  }
}

/**
 * Missing or non-function sanitize argument on post/edit.
 * Hard-floor — a comment is never stored without a valid injected sanitizer.
 */
export class CommentSanitizationError extends Error {
  override readonly name = 'CommentSanitizationError'
  readonly code = 'COMMENT_SANITIZATION' as const

  constructor(readonly detail: string) {
    super(`comment sanitization error: ${detail}`)
  }
}

/** The moderator failed, took too long, or answered something else than a status. */
export class CommentModerationError extends Error {
  get publicError() { return { code: 'COMMENT_MODERATION', status: 503 } }
  override readonly name = 'CommentModerationError'
  readonly code = 'COMMENT_MODERATION' as const

  constructor(readonly detail: string) {
    super(`comment moderation error: ${detail}`)
  }
}

/** The stored comment no longer matches the snapshot that was classified. */
export class CommentModerationConflictError extends Error {
  get publicError() { return { code: 'COMMENT_MODERATION_CONFLICT', status: 409 } }
  override readonly name = 'CommentModerationConflictError'
  readonly code = 'COMMENT_MODERATION_CONFLICT' as const

  constructor(readonly commentId: string) {
    super('comment changed while classification was running')
  }
}

/** Opaque keyset cursor is malformed / tampered. */
export class InvalidCursorError extends Error {
  get publicError() { return { code: 'COMMENT_INVALID_CURSOR', status: 400 } }
  override readonly name = 'InvalidCursorError'
  readonly code = 'COMMENT_INVALID_CURSOR' as const

  constructor() {
    super('comment cursor is invalid or tampered')
  }
}

/**
 * Structural type-guard — instanceof-free (cross-package dedup safety).
 * Matches any of the module's typed errors by structural `code` property.
 */
export function isCommentError(e: unknown): e is { code: string } {
  return (
    typeof e === 'object' &&
    e !== null &&
    'code' in e &&
    typeof (e as { code: unknown }).code === 'string' &&
    (e as { code: string }).code.startsWith('COMMENT_')
  )
}
