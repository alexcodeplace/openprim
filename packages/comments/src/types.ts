import type { SQL, SQLWrapper } from 'drizzle-orm'
import type { CommentModerator } from './moderation.js'

/** The record that a comment is about, for example `{ type: 'post', id: '42' }`. */
export type CommentTarget = { type: string; id: string }

/** Only moderators get to see the email address of a guest. */
export type CommentAuthor =
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; name: string; email?: string; url?: string }

export type CommentGuest = Omit<Extract<CommentAuthor, { kind: 'guest' }>, 'kind'>

export type CommentStatus = 'published' | 'pending' | 'spam' | 'trashed'

export type Comment = {
  id: string
  target: CommentTarget
  parentId: string | null
  author: CommentAuthor
  body: string
  /** The body after your `sanitize`, ready to show. */
  bodyHtml: string
  status: CommentStatus
  /** 0 for a comment, 1 for an answer to it, up to 5. */
  depth: number
  createdAt: string
  editedAt: string | null
}

export type CommentInput = {
  target: CommentTarget
  /** The comment that this one answers. */
  parentId?: string | null
  body: string
  /** Who writes, when nobody is signed in. */
  guest?: CommentGuest
  /** `pending` when you leave it out. Only moderators can set another one. */
  status?: CommentStatus
}

/** Turns the text into HTML that is safe to show. */
export type Sanitize = (raw: string) => string

export type ListQuery = {
  /** The record whose comments you want. Without it you get those of all records, which is for moderators only. */
  target?: CommentTarget
  /** `published` when you leave it out, or `pending` for a list without `target`. Only moderators see the others. */
  status?: CommentStatus | CommentStatus[]
  /** `oldest` for the comments of a record and `newest` without `target`, when you leave it out. */
  order?: 'oldest' | 'newest'
  /** 20 when you leave it out, and 200 at most. */
  limit?: number
  cursor?: string | null
  /** Also counts all comments that fit. */
  withTotal?: boolean
}

export type Page<T> = { items: T[]; nextCursor: string | null; total?: number }

export type CommentOptions = {
  /**
   * A condition of yours over the comments table, for example for the comments of one tenant. Every read and change
   * is limited to it. `post` applies it to the comment that is answered; check the target of a new comment yourself.
   */
  scope?: SQL
}

export interface CommentChange {
  readonly action: 'comment.posted' | 'comment.edited' | 'comment.moderated' | 'comment.removed'
  readonly id: string
  readonly target: CommentTarget
  /** `null` when nobody was signed in. */
  readonly userId: string | null
  readonly at: Date
  readonly before: Comment | null
  readonly after: Comment | null
}

export type ChangeOptions = CommentOptions & {
  /**
   * Returns queries of yours, for example for an audit log. They are saved together with the change, or not at all. Do nothing else
   * in it: D1 asks again when somebody else was faster.
   */
  onChange?(change: CommentChange): readonly SQLWrapper[]
}

export type TextOptions = ChangeOptions & { sanitize: Sanitize }

export type PostOptions = TextOptions & {
  /** Decides the status of a new comment. When it can't, the comment waits for you. */
  moderator?: CommentModerator
}
