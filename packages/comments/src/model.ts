import { CommentValidationError } from './errors.js'
import type { CommentAuthor, CommentTarget } from './types.js'

/** Maximum raw body length (cheap-DoS floor, spec §3). */
export const MAX_BODY_LEN = 10_000

export function validateTarget(target: unknown): asserts target is CommentTarget {
  if (
    typeof target !== 'object' ||
    target === null ||
    typeof (target as CommentTarget).type !== 'string' ||
    !(target as CommentTarget).type.trim() ||
    typeof (target as CommentTarget).id !== 'string' ||
    !(target as CommentTarget).id.trim()
    || (target as CommentTarget).type.length > MAX_BODY_LEN
    || (target as CommentTarget).id.length > MAX_BODY_LEN
  ) {
    throw new CommentValidationError('target', 'must have non-empty string type and id')
  }
}

function validateAuthor(author: unknown): asserts author is CommentAuthor {
  if (typeof author !== 'object' || author === null) {
    throw new CommentValidationError('author', 'is missing')
  }
  const a = author as Record<string, unknown>
  if (a.kind === 'user') {
    if (typeof a.userId !== 'string' || !a.userId.trim() || a.userId.length > MAX_BODY_LEN) {
      throw new CommentValidationError('author', 'needs the id of the user')
    }
  } else if (a.kind === 'guest') {
    if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > MAX_BODY_LEN) {
      throw new CommentValidationError('guest.name', 'is missing or too long')
    }
    for (const field of ['email', 'url'] as const) {
      if (a[field] !== undefined && (typeof a[field] !== 'string' || (a[field] as string).length > MAX_BODY_LEN)) {
        throw new CommentValidationError(`guest.${field}`, 'must be a text that is not too long')
      }
    }
    if (typeof a.url === 'string' && !isSafeAuthorUrl(a.url)) {
      throw new CommentValidationError('guest.url', 'must be an http or https address')
    }
  } else {
    throw new CommentValidationError('author', 'must be a user or a guest')
  }
}

/** False for a link a browser would run or open outside the web, such as `javascript:`. Text without a scheme stays allowed. */
export function isSafeAuthorUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return true
  }
}

export function assertBody(body: unknown): asserts body is string {
  if (typeof body !== 'string' || !body.trim()) throw new CommentValidationError('body', 'must not be empty')
  if (body.length > MAX_BODY_LEN) throw new CommentValidationError('body', `can have ${MAX_BODY_LEN} characters`)
}

export interface NewComment { target: CommentTarget; parentId: string | null; author: CommentAuthor; body: string }

/** Checks a comment, and copies it, so that nobody changes it while a moderator reads it. */
export function normalizeComment(raw: Omit<NewComment, 'parentId'> & { parentId?: string | null }): NewComment {
  if (typeof raw !== 'object' || raw === null) throw new CommentValidationError('input', 'must be an object')
  validateTarget(raw.target)
  assertBody(raw.body)
  validateAuthor(raw.author)

  const author: CommentAuthor = raw.author.kind === 'user'
    ? { kind: 'user', userId: raw.author.userId }
    : { kind: 'guest', name: raw.author.name,
        ...(raw.author.email !== undefined ? { email: raw.author.email } : {}),
        ...(raw.author.url !== undefined ? { url: raw.author.url } : {}) }
  return Object.freeze({
    target: Object.freeze({ type: raw.target.type, id: raw.target.id }),
    parentId: raw.parentId ?? null,
    author: Object.freeze(author),
    body: raw.body,
  })
}
