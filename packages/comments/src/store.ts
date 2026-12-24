import { and, count as countRows, eq, gt, inArray, lt, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { isD1Client, supportsPostgresTransactions } from '@openprim/db/locking'
import { isD1BatchError } from '@openprim/db/sqlite/d1'
import type { Actor } from '@openprim/util/actor'
import { assertMayChange, assertMayModerate, mayModerate } from './authz.js'
import { clampLimit, decodeCursor, encodeCursor, type Keyset } from './cursor.js'
import { CommentModerationConflictError, CommentNotFoundError, CommentSanitizationError, CommentValidationError } from './errors.js'
import { assertBody, isSafeAuthorUrl, normalizeComment, validateTarget } from './model.js'
import { classify, type CommentModerator } from './moderation.js'
import { comments, type CommentsDb, type CommentsSchema } from './schema.js'
import { scopeCondition } from './scope.js'
import type {
  ChangeOptions, Comment, CommentAuthor, CommentChange, CommentInput, CommentOptions, CommentStatus, CommentTarget, ListQuery, Page, PostOptions, TextOptions,
} from './types.js'

const MAX_DEPTH = 5
const STATUSES: readonly CommentStatus[] = ['published', 'pending', 'spam', 'trashed']

type Row = typeof comments.$inferSelect

/** The queries here mean the same on both databases, so they are written once, with the types of PostgreSQL. */
const on = (db: CommentsDb) => db as Querier<CommentsSchema>
const inScope = ({ scope }: CommentOptions) => scope === undefined ? undefined : scopeCondition(scope)
const isOn = (target: CommentTarget) => and(eq(comments.targetType, target.type), eq(comments.targetId, target.id))

/** What comes after a cursor. The order is by time and then by `seq`, which no two comments share. */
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

function authorOf(row: Pick<Row, 'authorKind' | 'authorUserId' | 'authorName' | 'authorEmail' | 'authorUrl'>, withEmail: boolean): CommentAuthor {
  if (row.authorKind === 'user') return { kind: 'user', userId: row.authorUserId ?? '' }
  return {
    kind: 'guest',
    name: row.authorName ?? '',
    ...(withEmail && row.authorEmail ? { email: row.authorEmail } : {}),
    // Rows stored before the check on input may still hold an unsafe link.
    ...(row.authorUrl && isSafeAuthorUrl(row.authorUrl) ? { url: row.authorUrl } : {}),
  }
}

/** Only moderators get the email address of a guest. */
function toComment(row: Omit<Row, 'seq'>, moderator: boolean): Comment {
  return {
    id: row.id,
    target: { type: row.targetType, id: row.targetId },
    parentId: row.parentId ?? null,
    author: authorOf(row, moderator),
    body: row.body,
    bodyHtml: row.bodyHtml,
    status: row.status,
    depth: row.depth,
    createdAt: row.createdAt,
    editedAt: row.editedAt ?? null,
  }
}

function assertSanitize(sanitize: unknown): void {
  if (typeof sanitize !== 'function') throw new CommentSanitizationError(`sanitize must be a function, got ${typeof sanitize}`)
}

/** The comments of a record, or of all records for a moderator. */
export async function list(db: CommentsDb, actor: Actor | null, query: ListQuery, options: CommentOptions = {}): Promise<Page<Comment>> {
  const { target, order = target ? 'oldest' : 'newest', cursor, withTotal } = query
  const asked = query.status === undefined ? [] : [query.status].flat()
  // An empty list is not "all of them".
  const statuses: readonly CommentStatus[] = asked.length > 0 ? asked : [target ? 'published' : 'pending']
  if (!target || statuses.some((status) => status !== 'published')) assertMayModerate(actor)
  if (target) validateTarget(target)

  const limit = clampLimit(query.limit)
  const wanted = and(target && isOn(target), inArray(comments.status, statuses), inScope(options))
  const total = withTotal ? { total: await countWhere(db, wanted) } : {}
  const rows = await on(db).select()
    .from(comments)
    .where(and(wanted, cursor ? keysetFilter(order, decodeCursor(cursor)) : undefined))
    .orderBy(...(order === 'oldest' ? [comments.createdAtMs, comments.seq] : [sql`${comments.createdAtMs} desc`, sql`${comments.seq} desc`]))
    .limit(limit + 1)

  const page = rows.slice(0, limit), last = page.at(-1)
  return {
    items: page.map((row) => toComment(row, mayModerate(actor))),
    nextCursor: rows.length > limit && last ? encodeCursor({ createdAtMs: last.createdAtMs, seq: last.seq }) : null,
    ...total,
  }
}

async function countWhere(db: CommentsDb, condition: SQL | undefined): Promise<number> {
  const [row] = await on(db).select({ n: countRows() }).from(comments).where(condition)
  return row?.n ?? 0
}

/** How many comments of a record are published. */
export function count(db: CommentsDb, target: CommentTarget, options: CommentOptions = {}): Promise<number> {
  return countWhere(db, and(isOn(target), eq(comments.status, 'published'), inScope(options)))
}

/** One comment when it is published, or `null`. Its author and moderators also get it before. */
export async function getById(db: CommentsDb, actor: Actor | null, id: string, options: CommentOptions = {}): Promise<Comment | null> {
  const moderator = mayModerate(actor)
  const own = actor ? and(eq(comments.authorKind, 'user'), eq(comments.authorUserId, actor.userId)) : undefined
  const readable = moderator ? undefined : or(eq(comments.status, 'published'), own)
  const [row] = await on(db).select().from(comments).where(and(eq(comments.id, id), readable, inScope(options))).limit(1)
  return row ? toComment(row, moderator) : null
}

/**
 * Saves a new comment. Pass `null` as the actor for a visitor, and who they are as `guest`. It waits for a moderator, unless your
 * `moderator` decides.
 */
export async function post(db: CommentsDb, actor: Actor | null, input: CommentInput, options: PostOptions): Promise<Comment> {
  assertSanitize(options.sanitize)
  const { target, parentId, body, guest, status: wanted } = input
  if (actor && guest) throw new CommentValidationError('guest', 'is only for visitors who are not signed in')
  if (!actor && !guest) throw new CommentValidationError('guest', 'a visitor needs a name')
  if (wanted !== undefined) assertStatus(wanted)
  if (wanted !== undefined && wanted !== 'pending') assertMayModerate(actor)
  const comment = normalizeComment({ target, parentId, body, author: actor ? { kind: 'user', userId: actor.userId } : { ...guest!, kind: 'guest' } })
  const status = wanted ?? (options.moderator ? await firstStatus(options.moderator, comment) : 'pending')

  const createdAtMs = Date.now(), { author } = comment
  const written = {
    id: crypto.randomUUID(),
    targetType: comment.target.type,
    targetId: comment.target.id,
    parentId: comment.parentId,
    authorKind: author.kind,
    authorUserId: author.kind === 'user' ? author.userId : null,
    authorName: author.kind === 'guest' ? author.name : null,
    authorEmail: author.kind === 'guest' ? author.email ?? null : null,
    authorUrl: author.kind === 'guest' ? author.url ?? null : null,
    body: comment.body,
    bodyHtml: options.sanitize(comment.body),
    status,
    createdAtMs,
    createdAt: new Date(createdAtMs).toISOString(),
    editedAt: null,
  }
  return change(db, actor, options, async (q) => {
    const parent = comment.parentId === null ? undefined : await readRow(q, comment.parentId, options, 'key share')
    if (comment.parentId !== null && !parent) throw new CommentValidationError('parentId', 'there is no such comment')
    if (parent && (parent.targetType !== written.targetType || parent.targetId !== written.targetId)) {
      throw new CommentValidationError('parentId', 'is a comment on another record')
    }
    const row = { ...written, depth: parent ? Math.min(parent.depth + 1, MAX_DEPTH) : 0 }
    return {
      checks: parent ? [sql`EXISTS (SELECT 1 FROM comments WHERE id = ${parent.id})`] : [],
      writes: [q.insert(comments).values(row)],
      changes: [{ action: 'comment.posted', before: null, after: row }],
      result: toComment(row, mayModerate(actor)),
    }
  })
}

async function firstStatus(moderator: CommentModerator, comment: Parameters<typeof classify>[1]): Promise<CommentStatus> {
  try {
    return await classify(moderator, comment)
  } catch {
    console.warn({ event: 'comment_moderation_failed', code: 'COMMENT_MODERATION' })
    return 'pending'
  }
}

/** Changes the text. A published comment waits for a moderator again, unless a moderator changed it. */
export async function edit(db: CommentsDb, actor: Actor, id: string, body: string, options: TextOptions): Promise<Comment> {
  assertSanitize(options.sanitize)
  return changeRow(db, actor, id, options, 'comment.edited', (row) => {
    assertMayChange(actor, authorOf(row, false))
    assertBody(body)
    const status = row.status === 'published' && !mayModerate(actor) ? 'pending' : row.status
    return { body, bodyHtml: options.sanitize(body), editedAt: new Date().toISOString(), status }
  })
}

/** For moderators. */
export async function setStatus(db: CommentsDb, actor: Actor, id: string, status: CommentStatus, options: ChangeOptions = {}): Promise<Comment> {
  assertMayModerate(actor)
  assertStatus(status)
  return changeRow(db, actor, id, options, 'comment.moderated', () => ({ status }))
}

/** Asks your moderator about a comment that is there already. When the comment changes meanwhile, it stays as it is. */
export async function moderate(db: CommentsDb, actor: Actor, id: string, moderator: CommentModerator, options: ChangeOptions = {}): Promise<Comment> {
  assertMayModerate(actor)
  const asked = await readRow(on(db), id, options)
  if (!asked) throw new CommentNotFoundError(`id=${id}`)
  const status = await classify(moderator, toComment(asked, true))
  return changeRow(db, actor, id, options, 'comment.moderated', (row) => {
    if (JSON.stringify(row) !== JSON.stringify(asked)) throw new CommentModerationConflictError(id)
    return { status }
  }, () => new CommentModerationConflictError(id))
}

/** Deletes a comment. When it has answers, only its text and what a guest said about themselves go, so that the answers keep their place. */
export async function remove(db: CommentsDb, actor: Actor, id: string, options: ChangeOptions = {}): Promise<void> {
  await change(db, actor, options, async (q) => {
    const row = await readRow(q, id, options, 'update')
    if (!row) throw new CommentNotFoundError(`id=${id}`)
    assertMayChange(actor, authorOf(row, false))
    const [answer] = await q.select({ id: comments.id }).from(comments).where(eq(comments.parentId, id)).limit(1)
    const hasAnswers = sql`EXISTS (SELECT 1 FROM comments WHERE parent_id = ${id})`
    const left = answer ? { ...row, body: '', bodyHtml: '', status: 'trashed' as const, authorName: null, authorEmail: null, authorUrl: null } : null
    return {
      checks: [sql`EXISTS (SELECT 1 FROM comments WHERE id = ${id})`, answer ? hasAnswers : sql`NOT ${hasAnswers}`],
      writes: [left
        ? q.update(comments).set({ body: '', bodyHtml: '', status: 'trashed', authorName: null, authorEmail: null, authorUrl: null }).where(eq(comments.id, id))
        : q.delete(comments).where(eq(comments.id, id))],
      changes: [{ action: 'comment.removed', before: row, after: left }],
      result: undefined,
    }
  })
}

/** Deletes all comments on a record, for example because the record itself is deleted. For moderators. */
export async function removeTarget(db: CommentsDb, actor: Actor, target: CommentTarget, options: ChangeOptions = {}): Promise<void> {
  assertMayModerate(actor)
  const all = and(isOn(target), inScope(options))
  const removed = (rows: readonly Row[]) => rows.map((row) => ({ action: 'comment.removed' as const, before: row, after: null }))
  await change(db, actor, options, async (q) => {
    if (!isD1Client(db)) {
      // This waits for the answers that are being saved. Only the next query sees them, so that one says what was deleted.
      await q.select({ id: comments.id }).from(comments).where(all).for('update')
      return { checks: [], writes: [], changes: removed(await q.delete(comments).where(all).returning()), result: undefined }
    }
    const rows = options.onChange ? await q.select().from(comments).where(all) : []
    return {
      checks: options.onChange ? [sql`(SELECT count(*) FROM ${comments} WHERE ${all}) = ${rows.length}`] : [],
      writes: [q.delete(comments).where(all)],
      changes: removed(rows),
      result: undefined,
    }
  })
}

function assertStatus(status: unknown): void {
  if (!STATUSES.includes(status as CommentStatus)) throw new CommentValidationError('status', `must be ${STATUSES.join(', ')}`)
}

async function readRow(q: Querier<CommentsSchema>, id: string, options: CommentOptions, lock?: 'update' | 'key share'): Promise<Row | undefined> {
  const query = q.select().from(comments).where(and(eq(comments.id, id), inScope(options))).limit(1)
  return (await (lock && !isD1Client(q) ? query.for(lock) : query))[0]
}

type Values = Partial<Pick<Row, 'body' | 'bodyHtml' | 'editedAt' | 'status'>>

function changeRow(
  db: CommentsDb, actor: Actor, id: string, options: ChangeOptions, action: CommentChange['action'],
  decide: (row: Row) => Values, gone: () => Error = () => new CommentNotFoundError(`id=${id}`),
): Promise<Comment> {
  return change(db, actor, options, async (q) => {
    const row = await readRow(q, id, options, 'update')
    if (!row) throw gone()
    const values = decide(row), after = { ...row, ...values }
    return {
      checks: [sql`EXISTS (SELECT 1 FROM comments WHERE id = ${id} AND seq = ${row.seq} AND status = ${row.status} AND body = ${row.body} AND body_html = ${row.bodyHtml} AND edited_at IS ${row.editedAt})`],
      writes: [q.update(comments).set(values).where(eq(comments.id, id))],
      changes: [{ action, before: row, after }],
      result: toComment(after, mayModerate(actor)),
    }
  })
}

interface Planned<T> {
  /** What has to be true still when the writes run. D1 checks it in the same batch, PostgreSQL has locked the rows. */
  readonly checks: readonly SQL[]
  readonly writes: readonly SQLWrapper[]
  readonly changes: readonly { action: CommentChange['action']; before: Omit<Row, 'seq'> | null; after: Omit<Row, 'seq'> | null }[]
  readonly result: T
}

const D1_ATTEMPTS = 5

/** Reads, decides and writes as one step, on both databases. On D1 a plan only reads, because it can be asked for more than once. */
async function change<T>(db: CommentsDb, actor: Actor | null, { onChange }: ChangeOptions, plan: (q: Querier<CommentsSchema>) => Promise<Planned<T>>): Promise<T> {
  const prepared = async (q: Querier<CommentsSchema>) => {
    const { checks, writes, changes, result } = await plan(q)
    const at = new Date()
    const more = onChange ? changes.flatMap(({ action, before, after }) => {
      const { id, targetType, targetId } = (after ?? before)!
      return onChange({
        action, id, target: { type: targetType, id: targetId }, userId: actor?.userId ?? null, at,
        before: before && toComment(before, true), after: after && toComment(after, true),
      })
    }) : []
    return { checks, writes: [...writes, ...more], result }
  }

  if (isD1Client(db)) {
    for (let attempt = 1; ; attempt++) {
      const { checks, writes, result } = await prepared(on(db))
      const holds = sql.join([sql`true`, ...checks.map((check) => sql`(${check})`)], sql` AND `)
      try {
        await db.batch([db.prepare(sql`SELECT CASE WHEN ${holds} THEN 1 ELSE json_extract('not-json', '$') END AS ok`), ...writes.map((write) => db.prepare(write))])
        return result
      } catch (error) {
        const changed = isD1BatchError(error) && error.detail.includes('malformed JSON')
        if (!changed || attempt === D1_ATTEMPTS) throw error
      }
    }
  }

  const run = async (q: Querier<CommentsSchema>) => {
    const { writes, result } = await prepared(q)
    // With `execute`, a query that was built with another client runs in this transaction too.
    for (const write of writes) await q.execute(write)
    return result
  }
  const q = on(db)
  if (!supportsPostgresTransactions(q)) throw new TypeError('this database client has no transactions. For Neon, use neon(url, schema) from @openprim/db/neon. For another Drizzle client that has them, use fromDrizzle(client) from @openprim/db')
  return q.transaction(run, { isolationLevel: 'read committed' })
}
