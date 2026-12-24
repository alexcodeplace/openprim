import type { Actor } from '@openprim/util/actor'
import { flag, handleCalls, listOf, maybe, number, oneOf, openRead, openWrite, orNull, refusal, shape, text, write, type CallOptions, type Reads } from '@openprim/util/calls'
import type { VisitorLimit } from '@openprim/util/rate-limit'
import type { CommentsDb } from './schema.js'
import { edit, list, post, remove, setStatus } from './store.js'
import type { CommentStatus, CommentTarget, PostOptions } from './types.js'

export type HandleCommentsOptions = CallOptions & PostOptions & {
  db: CommentsDb
  /**
   * Whether this person may see the record. Nobody reads or writes comments on one that is hidden, or that is not there. The actor is null
   * for a visitor.
   */
  mayRead(target: CommentTarget, actor: Actor | null): boolean | Promise<boolean>
  /** From `limitVisitors`. It is asked before a new comment is saved, because anybody can send one. */
  visitorLimit: VisitorLimit
}

const TEXTS = {
  COMMENT_RECORD_NOT_FOUND: 'This page is not there any more.',
  COMMENT_NOT_FOUND: 'This comment is not there any more.',
  COMMENT_VALIDATION: 'Please check your comment.',
  'COMMENT_VALIDATION.body': 'Please write something. Very long comments do not fit.',
  'COMMENT_VALIDATION.guest': 'Please enter your name.',
  'COMMENT_VALIDATION.guest.name': 'Please enter your name.',
  'COMMENT_VALIDATION.guest.url': 'Please enter an address that starts with https://.',
  COMMENT_INVALID_CURSOR: 'This page of the list is not there. Please load it again.',
}

const target = shape({ type: text, id: text })
const status = oneOf('published', 'pending', 'spam', 'trashed')
const statuses: Reads<CommentStatus | CommentStatus[]> = (value, field) => Array.isArray(value) ? listOf(status)(value, field) : status(value, field)

/**
 * The server side of comments, at one address, for visitors and for the people who review them. `httpComments` of
 * `@openprim/comments/browser` speaks to it. Let `actor` give null for a visitor.
 */
export async function handleComments(request: Request, options: HandleCommentsOptions): Promise<Response> {
  const { db, sanitize, moderator, scope, onChange } = options
  if (typeof options.mayRead !== 'function') throw new TypeError('mayRead is missing')
  if (typeof options.visitorLimit?.check !== 'function') throw new TypeError('visitorLimit is missing')
  const assertMayRead = async (record: CommentTarget, actor: Actor | null) => {
    if (!await options.mayRead(record, actor)) throw refusal('COMMENT_RECORD_NOT_FOUND', 404)
  }

  return handleCalls(request, { ...options, texts: { ...TEXTS, ...options.texts } }, {
    list: openRead({
      target: maybe(target), status: maybe(statuses), order: maybe(oneOf('oldest', 'newest')), limit: maybe(number), cursor: maybe(orNull(text)), withTotal: maybe(flag),
    }, async (query, actor) => {
      if (query.target) await assertMayRead(query.target, actor)
      return list(db, actor, query, { scope })
    }),
    post: openWrite({
      target, parentId: maybe(orNull(text)), body: text, status: maybe(status), guest: maybe(shape({ name: text, email: maybe(text), url: maybe(text) })),
    }, async (input, actor) => {
      await options.visitorLimit.check(request, 'comment')
      await assertMayRead(input.target, actor)
      return post(db, actor, input, { sanitize, moderator, scope, onChange })
    }),
    edit: write({ id: text, body: text }, ({ id, body }, actor) => edit(db, actor, id, body, { sanitize, scope, onChange })),
    setStatus: write({ id: text, status }, (input, actor) => setStatus(db, actor, input.id, input.status, { scope, onChange })),
    remove: write({ id: text }, ({ id }, actor) => remove(db, actor, id, { scope, onChange })),
  })
}
