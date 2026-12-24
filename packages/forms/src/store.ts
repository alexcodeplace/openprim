import { and, desc, eq, lt, sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { validateSubmission, toRecord } from './validate.js'
import { checkAntiSpam } from './antispam.js'
import { formSubmissions } from './schema.js'
import type { FormsDb, FormsSchema } from './schema.js'
import type { CleanSubmission, FieldError, FormDef, Result, StoredSubmission } from './types.js'

// Re-export the table + schema + DDL helper so an adopter (and the Gate-3 smoke) gets them from
// the `./store` subpath — the import-light `.` barrel must NOT carry drizzle schema. Migrations
// and the host deploy script (formsTableSql) need these.
export { formSubmissions, formsD1Sql, formsSchema, formsTableSql } from './schema.js'
export type { FormsDb, FormsSchema } from './schema.js'
export { pushSchema } from './migrate.js'

export type SavedSubmission = StoredSubmission & { repeated?: true }

export interface SubmissionStore {
  /**
   * With an `id` that has the same message already, it saves nothing and gives that message with `repeated`. A changed
   * message gets an id of its own.
   */
  record(s: Omit<StoredSubmission, 'id' | 'createdAt'> & { id?: string }): Promise<SavedSubmission>
  get(formId: string, id: string): Promise<StoredSubmission | null>
  /** `cursor` is the opaque `nextCursor` of the previous page; a malformed cursor rejects with RangeError. */
  list(
    formId: string,
    opts?: { limit?: number; cursor?: string; includeSpam?: boolean },
  ): Promise<{ items: StoredSubmission[]; nextCursor?: string }>
  delete(formId: string, id: string): Promise<void>
}

/**
 * Cap on each host-supplied `meta` string (ip/userAgent/ref). These are persisted, attacker-
 * influenced header values (User-Agent, Referer) — the module's "bounds every STORED value"
 * doctrine applies to them too, not just declared fields. 2k is generous for any real header.
 */
const META_MAX = 2_000
const capMeta = (v: string | undefined): string | undefined =>
  v === undefined ? undefined : v.length > META_MAX ? v.slice(0, META_MAX) : v

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_CURSOR_DATE = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/
const MAX_CURSOR_LENGTH = 128

/** Opaque keyset cursor: base64url of `createdAt|id` of the last row on the page. */
function encodeCursor(last: StoredSubmission): string {
  return btoa(`${last.createdAt}|${last.id}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function decodeCursor(cursor: string): { at: string; id?: string } {
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) {
    throw new RangeError('invalid submissions cursor')
  }
  // Legacy cursors use an ISO timestamp. Date.parse also interprets unrelated strings as dates.
  if (ISO_CURSOR_DATE.test(cursor) && !Number.isNaN(Date.parse(cursor))) {
    return { at: new Date(cursor).toISOString() }
  }
  let decoded: string | undefined
  try {
    decoded = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'))
  } catch {
    decoded = undefined
  }
  const [at, id, ...rest] = decoded?.split('|') ?? []
  if (at && id && rest.length === 0 && UUID_RE.test(id) && ISO_CURSOR_DATE.test(at) && !Number.isNaN(Date.parse(at))) {
    const canonical = new Date(at).toISOString()
    if (at === canonical) return { at, id }
  }
  throw new RangeError('invalid submissions cursor')
}

function sameData(a: CleanSubmission, b: CleanSubmission): boolean {
  const names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every((name) => JSON.stringify(a[name]) === JSON.stringify(b[name]))
}

function rowToSubmission(row: typeof formSubmissions.$inferSelect): StoredSubmission {
  return {
    id: row.id,
    formId: row.formId,
    data: row.data,
    createdAt: row.createdAt.toISOString(),
    meta: row.meta ?? undefined,
    spam: Boolean(row.spam), // D1 stores 0 and 1
  }
}

/**
 * Reference adapter over the `db` type-contract. All reads/writes are SCOPED by formId (IDOR floor):
 * a submission read MUST be authorized by the host before calling list/get; the store never
 * exposes a cross-form global read. Keyset paging by (created_at desc, id desc): the opaque cursor
 * names the last row's (createdAt, id), so rows sharing a millisecond are neither skipped nor repeated.
 */
export function createDbSubmissionStore(client: FormsDb): SubmissionStore {
  // The queries mean the same on both databases, so they are written once, with the types of PostgreSQL.
  const db = client as Querier<FormsSchema>
  const get: SubmissionStore['get'] = async (formId, id) => {
    const rows = await db
      .select()
      .from(formSubmissions)
      .where(and(eq(formSubmissions.id, id), eq(formSubmissions.formId, formId)))
      .limit(1)
    return rows[0] ? rowToSubmission(rows[0]) : null
  }
  return {
    get,
    async record(s) {
      const values = { formId: s.formId, data: s.data, meta: s.meta, spam: s.spam ?? false }
      if (s.id !== undefined) {
        const [row] = await db.insert(formSubmissions).values({ id: s.id, ...values }).onConflictDoNothing().returning()
        if (row) return rowToSubmission(row)
        const saved = await get(s.formId, s.id)
        if (saved && sameData(saved.data, s.data)) {
          if (values.spam || !saved.spam) return { ...saved, repeated: true }
          // It was taken for spam at first, and now it is not. When it comes twice at the same moment, one of them is the first.
          const [cleared] = await db.update(formSubmissions).set({ spam: false, meta: s.meta, createdAt: new Date() })
            .where(and(eq(formSubmissions.id, s.id), eq(formSubmissions.spam, true))).returning()
          return cleared ? rowToSubmission(cleared) : { ...saved, spam: false, repeated: true }
        }
      }
      const rows = await db.insert(formSubmissions).values(values).returning()
      return rowToSubmission(rows[0]!)
    },
    async list(formId, opts) {
      const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200)
      const conds = [eq(formSubmissions.formId, formId)]
      if (!opts?.includeSpam) conds.push(eq(formSubmissions.spam, false))
      if (opts?.cursor !== undefined) {
        const cursor = decodeCursor(opts.cursor)
        conds.push(
          cursor.id === undefined
            ? lt(formSubmissions.createdAt, new Date(cursor.at))
            : sql`(${formSubmissions.createdAt}, ${formSubmissions.id}) < (${sql.param(new Date(cursor.at), formSubmissions.createdAt)}, ${cursor.id})`,
        )
      }
      const rows = await db
        .select()
        .from(formSubmissions)
        .where(and(...conds))
        .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
        .limit(limit + 1)
      const items = rows.slice(0, limit).map(rowToSubmission)
      const nextCursor = rows.length > limit ? encodeCursor(items[items.length - 1]!) : undefined
      return { items, nextCursor }
    },
    async delete(formId, id) {
      await db
        .delete(formSubmissions)
        .where(and(eq(formSubmissions.id, id), eq(formSubmissions.formId, formId)))
    },
  }
}

/**
 * The one call a host endpoint wires: validate → anti-spam (sets the spam flag) → store.record.
 * Validation failure => Result error and NOTHING is stored. A spam verdict is stored with
 * spam=true (quarantine for review) — FLAG not drop (data-loss floor).
 */
export async function recordSubmission(args: {
  form: FormDef
  raw: Record<string, unknown> | FormData
  store: SubmissionStore
  /** A UUID for the message. The same message with the same id is saved once. */
  id?: string
  antispam: {
    renderToken?: string
    secret?: string
    now: number
    challengeToken?: string
    ip?: string
    userAgent?: string
    ref?: string
  }
}): Promise<Result<SavedSubmission, FieldError[]>> {
  const valid = validateSubmission(args.form, args.raw)
  if (!valid.ok) return valid // never stored on validation failure

  const verdict = await checkAntiSpam(args.form, toRecord(args.raw), {
    renderToken: args.antispam.renderToken,
    secret: args.antispam.secret,
    now: args.antispam.now,
    challengeToken: args.antispam.challengeToken,
    ip: args.antispam.ip,
  })

  const stored = await args.store.record({
    ...(args.id === undefined ? {} : { id: args.id }),
    formId: args.form.id,
    data: valid.value,
    meta: {
      ip: capMeta(args.antispam.ip),
      userAgent: capMeta(args.antispam.userAgent),
      ref: capMeta(args.antispam.ref),
    },
    spam: !verdict.ok, // FLAG not drop — quarantine for review
  })
  return { ok: true, value: stored }
}

/** Removes the address and browser of the people who sent a message more than so many days ago. Run it once a day. */
export async function forgetSenders(client: FormsDb, { olderThanDays }: { olderThanDays: number }): Promise<void> {
  if (!Number.isFinite(olderThanDays) || olderThanDays < 0) throw new RangeError('olderThanDays must be a number of days')
  const { meta, createdAt } = formSubmissions
  await (client as Querier<FormsSchema>)
    .update(formSubmissions)
    .set({ meta: isD1Client(client) ? sql`json_remove(${meta}, '$.ip', '$.userAgent')` : sql`${meta} - 'ip' - 'userAgent'` })
    .where(and(lt(createdAt, new Date(Date.now() - olderThanDays * 86_400_000)), sql`(${meta} ->> 'ip' IS NOT NULL OR ${meta} ->> 'userAgent' IS NOT NULL)`))
}
