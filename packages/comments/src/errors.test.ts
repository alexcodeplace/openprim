import { describe, expect, it } from 'vitest'
import {
  CommentNotFoundError,
  CommentSanitizationError,
  CommentValidationError,
  InvalidCursorError,
  isCommentError,
} from './errors.js'

describe('isCommentError — structural guard, instanceof-free', () => {
  it('accepts all module error types by code', () => {
    const errors = [
      new CommentValidationError('body', 'empty'),
      new CommentNotFoundError('id=1'),
      new CommentSanitizationError('missing sanitize fn'),
      new InvalidCursorError(),
    ]
    for (const e of errors) {
      expect(isCommentError(e)).toBe(true)
    }
  })

  it('rejects non-module objects without code or wrong prefix', () => {
    expect(isCommentError(new Error('plain'))).toBe(false)
    expect(isCommentError({ code: 'CONTENT_VALIDATION' })).toBe(false)
    expect(isCommentError(null)).toBe(false)
    expect(isCommentError(42)).toBe(false)
    expect(isCommentError(undefined)).toBe(false)
  })

  it('works on plain object with code — no instanceof needed', () => {
    // Two deduped copies of the same class STILL match the guard
    const fakeCopy = { code: 'COMMENT_VALIDATION', field: 'body', detail: 'too long' }
    expect(isCommentError(fakeCopy)).toBe(true)
  })

  it('errors carry contextful fields', () => {
    const v = new CommentValidationError('body', 'exceeds max')
    expect(v.field).toBe('body')
    expect(v.detail).toBe('exceeds max')
    expect(v.code).toBe('COMMENT_VALIDATION')
  })
})

it('recognizes moderation conflicts structurally without exposing comment content', async () => {
  const { CommentModerationConflictError } = await import('./errors.js')
  const error = new CommentModerationConflictError('comment-123')
  expect(error.code).toBe('COMMENT_MODERATION_CONFLICT')
  expect(error.commentId).toBe('comment-123')
  expect(isCommentError({ code: error.code })).toBe(true)
  expect(error.message).toBe('comment changed while classification was running')
})
