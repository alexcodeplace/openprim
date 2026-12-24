import { describe, expect, it } from 'vitest'
import { MAX_BODY_LEN, normalizeComment } from './model.js'
import { CommentValidationError } from './errors.js'

const target = { type: 'post', id: 'p1' }
const userAuthor = { kind: 'user' as const, userId: 'u1' }
const guestAuthor = { kind: 'guest' as const, name: 'Alice' }

describe('normalizeComment', () => {
  it('passes a valid user comment', () => {
    const result = normalizeComment({ target, author: userAuthor, body: 'Hello world' })
    expect(result.body).toBe('Hello world')
    expect(result.target).toEqual(target)
    expect(result.author).toEqual(userAuthor)
  })

  it('passes a valid guest comment', () => {
    const result = normalizeComment({ target, author: guestAuthor, body: 'hi' })
    expect(result.author).toEqual(guestAuthor)
  })

  it('throws on empty body', () => {
    expect(() => normalizeComment({ target, author: userAuthor, body: '' })).toThrow(CommentValidationError)
    expect(() => normalizeComment({ target, author: userAuthor, body: '   ' })).toThrow(CommentValidationError)
  })

  it('throws on body exceeding MAX_BODY_LEN', () => {
    const longBody = 'x'.repeat(MAX_BODY_LEN + 1)
    const err = (() => {
      try {
        normalizeComment({ target, author: userAuthor, body: longBody })
      } catch (e) {
        return e
      }
    })()
    expect(err).toBeInstanceOf(CommentValidationError)
    expect((err as CommentValidationError).field).toBe('body')
  })

  it('accepts body exactly at MAX_BODY_LEN', () => {
    const body = 'x'.repeat(MAX_BODY_LEN)
    expect(() => normalizeComment({ target, author: userAuthor, body })).not.toThrow()
  })

  it('throws on missing target type', () => {
    expect(() =>
      normalizeComment({ target: { type: '', id: 'p1' }, author: userAuthor, body: 'ok' }),
    ).toThrow(CommentValidationError)
  })

  it('throws on missing target id', () => {
    expect(() =>
      normalizeComment({ target: { type: 'post', id: '' }, author: userAuthor, body: 'ok' }),
    ).toThrow(CommentValidationError)
  })

  it('throws on guest without name', () => {
    expect(() =>
      normalizeComment({
        target,
        author: { kind: 'guest', name: '' } as ReturnType<typeof Object>,
        body: 'hi',
      }),
    ).toThrow(CommentValidationError)
  })

  it('throws on user without userId', () => {
    expect(() =>
      normalizeComment({
        target,
        author: { kind: 'user', userId: '' } as ReturnType<typeof Object>,
        body: 'hi',
      }),
    ).toThrow(CommentValidationError)
  })

  it('throws on unknown author kind', () => {
    expect(() =>
      normalizeComment({
        target,
        author: { kind: 'org', name: 'ACME' } as ReturnType<typeof Object>,
        body: 'hi',
      }),
    ).toThrow(CommentValidationError)
  })
})

it('rejects malformed or unbounded private metadata instead of carrying it to a classifier', () => {
  for (const author of [{ ...guestAuthor, email: 123 }, { ...guestAuthor, url: null }, { ...guestAuthor, name: 'x'.repeat(MAX_BODY_LEN + 1) }]) {
    expect(() => normalizeComment({ target, author, body: 'hi' } as never)).toThrow(CommentValidationError)
  }
  expect(() => normalizeComment({ target: { type: 'post', id: 'x'.repeat(MAX_BODY_LEN + 1) }, author: guestAuthor, body: 'hi' })).toThrow(CommentValidationError)
})

it('returns a detached immutable input and strips unknown author/target metadata', () => {
  const source = { target: { ...target, secret: 'target-secret' }, author: { ...guestAuthor, secret: 'author-secret' }, body: 'hi' }
  const prepared = normalizeComment(source)
  source.target.id = 'changed'; source.author.name = 'changed'
  expect(prepared.target).toEqual(target)
  expect(prepared.author).toEqual(guestAuthor)
  expect(Object.isFrozen(prepared)).toBe(true)
  expect(Object.isFrozen(prepared.target)).toBe(true)
  expect(Object.isFrozen(prepared.author)).toBe(true)
})
