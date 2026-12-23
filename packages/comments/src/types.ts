import type { SQL } from 'drizzle-orm'

/** Polymorphic entity attach — opaque to the module. */
export type CommentTarget = { type: string; id: string }

/**
 * standard comment author: registered user OR anonymous guest.
 * email is stored but REDACTED from non-moderator reads (spec §3 info-disclosure floor).
 */
export type CommentAuthor =
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; name: string; email?: string; url?: string }

/** Moderation lifecycle. */
export type CommentStatus = 'published' | 'pending' | 'spam' | 'trashed'

export type Comment = {
  id: string
  target: CommentTarget
  parentId: string | null
  author: CommentAuthor
  body: string
  /** Sanitized HTML — render-safe; XSS hard-floor. */
  bodyHtml: string
  status: CommentStatus
  /** STORED at insert (= parent.depth+1, 0 top-level); immutable. */
  depth: number
  /** ISO-8601 UTC, re-derived from createdAtMs (record-store lesson). */
  createdAt: string
  editedAt: string | null
}

export type CommentInput = {
  target: CommentTarget
  parentId?: string | null
  author: CommentAuthor
  body: string
  /**
   * Default 'pending' (hard-floor #3).
   * Non-moderator caller passing anything other than 'pending' → CommentAuthzError.
   */
  initialStatus?: CommentStatus
}

/** Host-injected HTML sanitizer — REQUIRED on post/edit; no default no-op. */
export type Sanitize = (raw: string) => string

/** Capability-based actor — role resolution is the caller's concern (content parity). */
export type Actor = { id: string; canModerate?: boolean }

export type EntityRef = { id: string; target: CommentTarget }

export type ListQuery = {
  /** Default 'published' only; other statuses require actor.canModerate. */
  status?: CommentStatus | CommentStatus[]
  /** Default 'oldest' (chronological thread display). */
  order?: 'oldest' | 'newest'
  /** Clamped; never throws. */
  limit?: number
  /** Opaque base64url keyset over NUMERIC (createdAtMs, seq). */
  cursor?: string
  /** Also count all comments that the list goes through, as `total`. */
  withTotal?: boolean
}

export type Page<T> = { items: T[]; nextCursor: string | null; /** On request, with `withTotal`. */ total?: number }

export type StoreOpts = {
  /**
   * Trusted SQL of the host over the comments table, for example for the comments of one tenant. Every read and change
   * is limited to it. `post` applies it to the parent comment; check the target of a new comment yourself.
   */
  scope?: SQL
}
