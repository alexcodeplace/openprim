import { and, count as countRows, eq, gt, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { supportsPostgresTransactions } from '@openprim/db/locking'
import { assertCanModerate, assertCanModify, assertCanPostAs } from './authz.js'
import { clampLimit, decodeCursor, encodeCursor, type Keyset } from './cursor.js'
import { deriveCreatedAt } from './derive.js'
import {
  CommentAuthzError,
  CommentModerationConflictError,
  CommentNotFoundError,
  CommentSanitizationError,
  CommentValidationError,
} from './errors.js'
import { isSafeAuthorUrl, normalizeCommentInput, MAX_BODY_LEN, type NormalizedCommentInput } from './model.js'
import { comments, type CommentsDb, type CommentsSchema } from './schema.js'
import { scopeCondition } from './scope.js'
import type { Actor, Comment, CommentAuthor, CommentInput, CommentStatus, CommentTarget, EntityRef, ListQuery, Page, StoreOpts } from './types.js'

/** Maximum thread depth (spec §3 — FZ depth-cap=5). */
const MAX_DEPTH = 5

type Row = typeof comments.$inferSelect

/** The queries here mean the same on both databases, so they are written once, with the types of PostgreSQL. */
const on = (db: CommentsDb) => db as Querier<CommentsSchema>
async function countWhere(db: CommentsDb, condition: SQL | undefined): Promise<number> {
  const [row] = await on(db).select({ n: countRows() }).from(comments).where(condition)
  return row?.n ?? 0
}
const inScope = (opts: StoreOpts) => opts.scope === undefined ? undefined : scopeCondition(opts.scope)

/**
 * keysetFilter — the strict-ordered cursor predicate over NUMERIC (createdAtMs, seq).
 * Shared by list (target-scoped) and listForModeration (cross-target); both rely on
 * (createdAtMs, seq) being a TOTAL order — seq is a per-store bigserial, so this holds
 * globally (regardless of target).
 */
function keysetFilter(order: 'oldest' | 'newest', key: Keyset) {
  if (order === 'oldest') {
    return or(
      gt(comments.createdAtMs, key.createdAtMs),
      and(eq(comments.createdAtMs, key.createdAtMs), gt(comments.seq, key.seq))!,
    )!
  }
  return or(
    lt(comments.createdAtMs, key.createdAtMs),
    and(eq(comments.createdAtMs, key.createdAtMs), lt(comments.seq, key.seq))!,
  )!
}

/**
 * Map a DB row to a Comment — viewer-aware (spec §3 info-disclosure: guest email redacted
 * unless actor.canModerate).
 */
function toComment(row: Row, canModerate = false): Comment {
  let author: CommentAuthor
  if (row.authorKind === 'user') {
    author = { kind: 'user', userId: row.authorUserId ?? '' }
  } else {
    // guest — conditionally redact email; url is public (standard comment behavior)
    author = {
      kind: 'guest',
      name: row.authorName ?? '',
      ...(canModerate && row.authorEmail ? { email: row.authorEmail } : {}),
      // Rows stored before the check on input may still hold an unsafe link.
      ...(row.authorUrl && isSafeAuthorUrl(row.authorUrl) ? { url: row.authorUrl } : {}),
    }
  }

  return {
    id: row.id,
    target: { type: row.targetType, id: row.targetId },
    parentId: row.parentId ?? null,
    author,
    body: row.body,
    bodyHtml: row.bodyHtml,
    status: row.status,
    depth: row.depth,
    createdAt: row.createdAt,
    editedAt: row.editedAt ?? null,
  }
}

export function assertSanitize(sanitize: unknown, verb: string): asserts sanitize is (raw: string) => string {
  if (typeof sanitize !== 'function') {
    throw new CommentSanitizationError(`${verb}: sanitize must be a function, got ${typeof sanitize}`)
  }
}

/**
 * list — flat paginated Page<Comment>.
 * Default: status='published', order='oldest', limit=20.
 * Non-published statuses require actor.canModerate → CommentAuthzError.
 * Keyset: NUMERIC (createdAtMs, seq) — collation-safe (spec §3 ordering floor).
 */
export async function list(
  db: CommentsDb,
  target: CommentTarget,
  query: ListQuery = {},
  actor?: Actor,
  opts: StoreOpts = {},
): Promise<Page<Comment>> {
  const order = query.order ?? 'oldest'
  const limit = clampLimit(query.limit)

  // Resolve statuses to filter on
  let requestedStatuses: CommentStatus[] = query.status
    ? Array.isArray(query.status) ? query.status : [query.status]
    : ['published']

  // Degenerate empty array (e.g. an untrusted `status: []` forwarded from a route)
  // must NEVER widen visibility — collapse to the safe public default (spec §3:
  // "DEFAULT 'published' only"). Without this, an empty list skips the canModerate
  // gate below AND degrades the WHERE to target-only → public disclosure of
  // pending/spam/trashed rows (hard-floor #3/#4).
  if (requestedStatuses.length === 0) requestedStatuses = ['published']

  // Non-published statuses require canModerate
  const nonPublished = requestedStatuses.filter((s) => s !== 'published')
  if (nonPublished.length > 0 && !actor?.canModerate) {
    throw new CommentAuthzError(
      'list',
      actor?.id ?? null,
      '(list)',
      `viewing non-published statuses [${nonPublished.join(',')}] requires canModerate`,
    )
  }

  // Base filters
  const filters = [
    eq(comments.targetType, target.type),
    eq(comments.targetId, target.id),
  ]

  // Status filter
  if (requestedStatuses.length === 1) {
    filters.push(eq(comments.status, requestedStatuses[0]!))
  } else {
    filters.push(
      or(...requestedStatuses.map((s) => eq(comments.status, s)))!,
    )
  }

  // Keyset cursor predicate
  const total = query.withTotal ? { total: await countWhere(db, and(...filters, inScope(opts))) } : {}
  if (query.cursor) {
    filters.push(keysetFilter(order, decodeCursor(query.cursor)))
  }

  // Fetch limit+1 to detect next page
  const rows = await on(db).select()
    .from(comments)
    .where(and(...filters, inScope(opts)))
    .orderBy(
      ...(order === 'oldest'
        ? [comments.createdAtMs, comments.seq]
        : [sql`${comments.createdAtMs} desc`, sql`${comments.seq} desc`]),
    )
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows

  const canMod = actor?.canModerate ?? false
  const items = pageRows.map((r) => toComment(r, canMod))

  let nextCursor: string | null = null
  if (hasMore && pageRows.length > 0) {
    const last = pageRows[pageRows.length - 1]!
    nextCursor = encodeCursor({ createdAtMs: last.createdAtMs, seq: last.seq })
  }

  return { items, nextCursor, ...total }
}

/**
 * getById — one published comment, or null; same guest-email redaction as list.
 * A signed-in author also gets their own comment and a moderator any comment, whatever its status.
 */
export async function getById(
  db: CommentsDb,
  id: string,
  actor?: Actor,
  opts: StoreOpts = {},
): Promise<Comment | null> {
  const canModerate = actor?.canModerate ?? false
  const own = actor ? and(eq(comments.authorKind, 'user'), eq(comments.authorUserId, actor.id)) : undefined
  const readable = canModerate ? undefined : or(eq(comments.status, 'published'), own)
  const [row] = await on(db).select().from(comments).where(and(eq(comments.id, id), readable, inScope(opts))).limit(1)
  return row ? toComment(row, canModerate) : null
}

async function getRow(db: CommentsDb, id: string, opts: StoreOpts): Promise<Row> {
  const [row] = await on(db).select().from(comments).where(and(eq(comments.id, id), inScope(opts))).limit(1)
  if (!row) throw new CommentNotFoundError(`id=${id}`)
  return row
}

/** Internal, non-barrelled snapshot. Authorization precedes classification and provider I/O. */
export async function loadModerationSnapshot(
  db: CommentsDb, id: string, actor: Actor, opts: StoreOpts = {},
): Promise<{ row: Readonly<Row>; comment: Comment }> {
  assertCanModerate(actor, 'moderate', id)
  const row = Object.freeze({ ...await getRow(db, id, opts) })
  return { row, comment: toComment(row, true) }
}

/** Internal snapshot compare-and-set. Never hold a transaction open across classification. */
export async function applyModeratedStatus(
  db: CommentsDb, snapshot: Readonly<Row>,
  status: Extract<CommentStatus, 'published' | 'pending' | 'spam'>,
  actor: Actor, opts: StoreOpts = {},
): Promise<Comment> {
  assertCanModerate(actor, 'moderate', snapshot.id)
  const [updated] = await on(db).update(comments).set({ status }).where(and(
    inScope(opts), eq(comments.id, snapshot.id), eq(comments.seq, snapshot.seq),
    eq(comments.body, snapshot.body), eq(comments.bodyHtml, snapshot.bodyHtml),
    eq(comments.status, snapshot.status),
    snapshot.editedAt === null ? isNull(comments.editedAt) : eq(comments.editedAt, snapshot.editedAt),
    eq(comments.targetType, snapshot.targetType), eq(comments.targetId, snapshot.targetId),
    eq(comments.authorKind, snapshot.authorKind),
    snapshot.authorUserId === null ? isNull(comments.authorUserId) : eq(comments.authorUserId, snapshot.authorUserId),
    snapshot.authorName === null ? isNull(comments.authorName) : eq(comments.authorName, snapshot.authorName),
    snapshot.authorEmail === null ? isNull(comments.authorEmail) : eq(comments.authorEmail, snapshot.authorEmail),
    snapshot.authorUrl === null ? isNull(comments.authorUrl) : eq(comments.authorUrl, snapshot.authorUrl),
  )).returning()
  if (!updated) throw new CommentModerationConflictError(snapshot.id)
  return toComment(updated, true)
}

/**
 * insertComment — internal create core (subpath-private; NOT barrelled).
 * Parent validation + depth + sanitize + author-mapping + insert with explicit status.
 */
export async function insertComment(
  db: CommentsDb,
  normalized: NormalizedCommentInput,
  status: CommentStatus,
  sanitize: (raw: string) => string,
  opts: StoreOpts = {},
): Promise<EntityRef> {
  let depth = 0
  if (normalized.parentId) {
    const parent = await on(db).select()
      .from(comments)
      .where(and(eq(comments.id, normalized.parentId), inScope(opts)))
      .limit(1)
    if (!parent[0]) {
      throw new CommentValidationError('parentId', `parent comment not found: ${normalized.parentId}`)
    }
    if (
      parent[0].targetType !== normalized.target.type ||
      parent[0].targetId !== normalized.target.id
    ) {
      throw new CommentValidationError('parentId', 'parent comment belongs to a different target')
    }
    depth = Math.min(parent[0].depth + 1, MAX_DEPTH)
  }

  const { createdAtMs, createdAt } = deriveCreatedAt(() => new Date().toISOString())
  const bodyHtml = sanitize(normalized.body)
  const id = crypto.randomUUID()

  const authorKind = normalized.author.kind
  const authorUserId = authorKind === 'user' ? normalized.author.userId : null
  const authorName = authorKind === 'guest' ? normalized.author.name : null
  const authorEmail = authorKind === 'guest' ? (normalized.author.email ?? null) : null
  const authorUrl = authorKind === 'guest' ? (normalized.author.url ?? null) : null

  await on(db).insert(comments).values({
    id,
    targetType: normalized.target.type,
    targetId: normalized.target.id,
    parentId: normalized.parentId ?? null,
    depth,
    authorKind,
    authorUserId,
    authorName,
    authorEmail,
    authorUrl,
    body: normalized.body,
    bodyHtml,
    status,
    createdAtMs,
    createdAt,
    editedAt: null,
  })

  return { id, target: normalized.target }
}

/**
 * post — create a new comment.
 * sanitize REQUIRED (hard-floor #1); missing/non-function → CommentSanitizationError.
 * initialStatus defaults to 'pending'; non-moderator passing non-pending → CommentAuthzError.
 * depth stored at insert: parent.depth+1 capped at MAX_DEPTH; 0 for top-level.
 * Validates parent exists + shares same target.
 */
export async function post(
  db: CommentsDb,
  input: CommentInput,
  actor: Actor | null,
  sanitize: unknown,
  opts: StoreOpts = {},
): Promise<EntityRef> {
  assertSanitize(sanitize, 'post')
  const normalized = normalizeCommentInput(input)
  assertCanPostAs(actor, normalized.author)

  // Resolve initial status — hard-floor #3
  let initialStatus: CommentStatus = 'pending'
  if (normalized.initialStatus && normalized.initialStatus !== 'pending') {
    if (!actor?.canModerate) {
      throw new CommentAuthzError(
        'post',
        actor?.id ?? null,
        '(new)',
        `non-moderator cannot set initialStatus to '${normalized.initialStatus}'`,
      )
    }
    initialStatus = normalized.initialStatus
  } else if (normalized.initialStatus === 'pending') {
    initialStatus = 'pending'
  }

  return insertComment(db, normalized, initialStatus, sanitize, opts)
}

/**
 * edit — update body + re-sanitize bodyHtml + bump editedAt.
 * A published comment waits for review again, unless a moderator edited it. Other statuses stay as they are.
 * sanitize REQUIRED (hard-floor #1).
 * authz: author or canModerate (hard-floor #2).
 */
export async function edit(
  db: CommentsDb,
  id: string,
  body: string,
  actor: Actor,
  sanitize: unknown,
  opts: StoreOpts = {},
): Promise<EntityRef> {
  assertSanitize(sanitize, 'edit')
  const row = await getRow(db, id, opts)
  const owner = rowToAuthor(row)
  assertCanModify(actor, 'edit', owner, id)

  // Validate body
  if (typeof body !== 'string' || !body.trim()) {
    throw new CommentValidationError('body', 'must not be empty')
  }
  if (body.length > MAX_BODY_LEN) {
    throw new CommentValidationError('body', `exceeds maximum length of ${MAX_BODY_LEN} characters`)
  }

  const bodyHtml = sanitize(body)
  const editedAt = new Date().toISOString()

  const status = actor.canModerate ? undefined : sql`CASE WHEN ${comments.status} = 'published' THEN 'pending' ELSE ${comments.status} END`
  const [edited] = await on(db).update(comments).set({ body, bodyHtml, editedAt, status })
    .where(and(eq(comments.id, id), inScope(opts))).returning({ id: comments.id })
  if (!edited) throw new CommentNotFoundError(`id=${id}`)

  return { id, target: { type: row.targetType, id: row.targetId } }
}

/**
 * setStatus — moderation transition.
 * Requires actor.canModerate (hard-floor #2).
 */
export async function setStatus(
  db: CommentsDb,
  id: string,
  status: CommentStatus,
  actor: Actor,
  opts: StoreOpts = {},
): Promise<EntityRef> {
  assertCanModerate(actor, 'setStatus', id)
  const [row] = await on(db).update(comments).set({ status }).where(and(eq(comments.id, id), inScope(opts))).returning()
  if (!row) throw new CommentNotFoundError(`id=${id}`)
  return { id, target: { type: row.targetType, id: row.targetId } }
}

/**
 * remove — tombstone if children exist, else hard-delete (spec §3 deletion floor).
 * authz: author or canModerate (hard-floor #2).
 */
export async function remove(
  db: CommentsDb,
  id: string,
  actor: Actor,
  opts: StoreOpts = {},
): Promise<void> {
  const row = await getRow(db, id, opts)
  const owner = rowToAuthor(row)
  assertCanModify(actor, 'remove', owner, id)

  const q = on(db)
  if (!supportsPostgresTransactions(q)) return removeRow(q, id, opts)
  // PostgreSQL looks for replies before it waits for one that is being saved. So wait first, and then look.
  await q.transaction(async (tx) => {
    await tx.select({ id: comments.id }).from(comments).where(and(eq(comments.id, id), inScope(opts))).for('update')
    await removeRow(tx, id, opts)
  }, { isolationLevel: 'read committed' })
}

async function removeRow(db: Querier<CommentsSchema>, id: string, opts: StoreOpts): Promise<void> {
  // Leaf — hard-delete. The delete itself looks for replies, so that one that arrives now is not in its way.
  const isLeaf = sql`NOT EXISTS (SELECT 1 FROM ${comments} AS reply WHERE reply.parent_id = ${id})`
  const [deleted] = await db.delete(comments).where(and(eq(comments.id, id), inScope(opts), isLeaf)).returning({ id: comments.id })
  if (deleted) return

  // TOMBSTONE: keep row, blank body+bodyHtml, status=trashed, null PII
  await db.update(comments)
    .set({
      body: '',
      bodyHtml: '',
      status: 'trashed',
      authorName: null,
      authorEmail: null,
      authorUrl: null,
    })
    .where(and(eq(comments.id, id), inScope(opts)))
}

/**
 * count — published-only count for "N comments" display.
 */
export async function count(
  db: CommentsDb,
  target: CommentTarget,
  opts: StoreOpts = {},
): Promise<number> {
  const [row] = await on(db).select({ n: countRows() })
    .from(comments)
    .where(
      and(
        eq(comments.targetType, target.type),
        eq(comments.targetId, target.id),
        eq(comments.status, 'published'),
        inScope(opts),
      ),
    )
  return row?.n ?? 0
}

/**
 * listForModeration — CROSS-TARGET moderation queue (spec §3 hard-floor #5).
 * NO target filter — scans all rows, filtered by status only.
 * actor REQUIRED + canModerate UNCONDITIONAL (fail-closed) — cross-target enumeration is
 * privileged even for published rows. Default status=['pending'], default order='newest'.
 * Keyset (createdAtMs, seq) is globally sound (seq = per-store bigserial — total order
 * across all targets). Guest email VISIBLE (moderator-only by construction).
 */
export async function listForModeration(
  db: CommentsDb,
  query: ListQuery = {},
  actor: Actor,
  opts: StoreOpts = {},
): Promise<Page<Comment>> {
  // Fail-closed: cross-target enumeration is moderator-only, UNCONDITIONALLY (hard-floor #5)
  if (!actor?.canModerate) {
    throw new CommentAuthzError(
      'listForModeration',
      actor?.id ?? null,
      '(cross-target)',
      'cross-target moderation listing requires canModerate',
    )
  }

  const order = query.order ?? 'newest'
  const limit = clampLimit(query.limit)

  // Resolve statuses — default to the moderation queue (pending); empty array never widens
  let requestedStatuses: CommentStatus[] = query.status
    ? Array.isArray(query.status) ? query.status : [query.status]
    : ['pending']
  if (requestedStatuses.length === 0) requestedStatuses = ['pending']

  // Status filter ONLY — no target predicate (cross-target)
  const filters = [
    requestedStatuses.length === 1
      ? eq(comments.status, requestedStatuses[0]!)
      : or(...requestedStatuses.map((s) => eq(comments.status, s)))!,
  ]

  const total = query.withTotal ? { total: await countWhere(db, and(...filters, inScope(opts))) } : {}
  if (query.cursor) {
    filters.push(keysetFilter(order, decodeCursor(query.cursor)))
  }

  const rows = await on(db).select()
    .from(comments)
    .where(and(...filters, inScope(opts)))
    .orderBy(
      ...(order === 'oldest'
        ? [comments.createdAtMs, comments.seq]
        : [sql`${comments.createdAtMs} desc`, sql`${comments.seq} desc`]),
    )
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const items = pageRows.map((r) => toComment(r, true)) // canModerate by construction

  let nextCursor: string | null = null
  if (hasMore && pageRows.length > 0) {
    const last = pageRows[pageRows.length - 1]!
    nextCursor = encodeCursor({ createdAtMs: last.createdAtMs, seq: last.seq })
  }

  return { items, nextCursor, ...total }
}

/** Deletes all comments on a record, for example because the record itself is deleted. For moderators. */
export async function removeTarget(db: CommentsDb, target: CommentTarget, actor: Actor, opts: StoreOpts = {}): Promise<void> {
  assertCanModerate(actor, 'removeTarget', target.id)
  const q = on(db), onTarget = and(eq(comments.targetType, target.type), eq(comments.targetId, target.id), inScope(opts))
  if (!supportsPostgresTransactions(q)) {
    await on(db).delete(comments).where(onTarget)
    return
  }
  // As in `remove`: first wait for the replies that are being saved, and then delete them too.
  await q.transaction(async (tx) => {
    await tx.select({ id: comments.id }).from(comments).where(onTarget).for('update')
    await tx.delete(comments).where(onTarget)
  }, { isolationLevel: 'read committed' })
}

// Helper: extract CommentAuthor from a row (used for authz checks)
function rowToAuthor(row: Row): CommentAuthor {
  if (row.authorKind === 'user') {
    return { kind: 'user', userId: row.authorUserId ?? '' }
  }
  return { kind: 'guest', name: row.authorName ?? '' }
}
