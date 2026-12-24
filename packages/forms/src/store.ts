import { and, desc, eq, lt, sql, type SQLWrapper } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { isD1Client, supportsPostgresTransactions } from '@openprim/db/locking'
import { isD1BatchError } from '@openprim/db/sqlite/d1'
import { assertCan, type Actor } from '@openprim/util/actor'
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

/** Where `receiveForm` and `recordSubmission` save a message. */
export interface SubmissionStore {
  /**
   * With an `id` that has the same message already, it saves nothing and gives that message with `repeated`. A changed
   * message gets an id of its own.
   */
  record(s: Omit<StoredSubmission, 'id' | 'createdAt'> & { id?: string }): Promise<SavedSubmission>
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
const MAX_CURSOR_LENGTH = 128

/** Opaque keyset cursor: base64url of `createdAt|id` of the last row on the page. */
function encodeCursor(last: StoredSubmission): string {
  return btoa(`${last.createdAt}|${last.id}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

class InvalidCursorError extends RangeError {
  get publicError() { return { code: 'FORMS_INVALID_CURSOR', status: 400 } }
  override readonly name = 'InvalidCursorError'
}

function decodeCursor(cursor: string): { at: string; id: string } {
  if (typeof cursor === 'string' && cursor.length <= MAX_CURSOR_LENGTH) {
    try {
      const [at = '', id = '', ...rest] = atob(cursor.replace(/-/g, '+').replace(/_/g, '/')).split('|')
      if (rest.length === 0 && UUID_RE.test(id) && new Date(at).toISOString() === at) return { at, id }
    } catch {
      // Not from us. It ends below.
    }
  }
  throw new InvalidCursorError('the cursor is not from a list of submissions')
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

// The queries mean the same on both databases, so they are written once, with the types of PostgreSQL.
const on = (client: FormsDb) => client as Querier<FormsSchema>
const isMessage = (formId: string, id: string) => and(eq(formSubmissions.id, id), eq(formSubmissions.formId, formId))

async function find(client: FormsDb, formId: string, id: string): Promise<StoredSubmission | null> {
  if (!UUID_RE.test(id)) return null // PostgreSQL would fail, because the column only takes ids
  const [row] = await on(client).select().from(formSubmissions).where(isMessage(formId, id)).limit(1)
  return row ? rowToSubmission(row) : null
}

/** Saves messages in your database. */
export function createDbSubmissionStore(client: FormsDb): SubmissionStore {
  const db = on(client)
  return {
    async record(s) {
      const values = { formId: s.formId, data: s.data, meta: s.meta, spam: s.spam ?? false }
      if (s.id !== undefined) {
        const [row] = await db.insert(formSubmissions).values({ id: s.id, ...values }).onConflictDoNothing().returning()
        if (row) return rowToSubmission(row)
        const saved = await find(client, s.formId, s.id)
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
  }
}

export interface ListSubmissionsQuery {
  /** 50 when you leave it out, and 200 at most. */
  limit?: number
  /** The `nextCursor` of the page before. */
  cursor?: string | null
  includeSpam?: boolean
}

/** The messages of one form, the newest first. Needs the right `forms.read`. */
export async function listSubmissions(
  client: FormsDb, actor: Actor, formId: string, { limit = 50, cursor, includeSpam }: ListSubmissionsQuery = {},
): Promise<{ items: StoredSubmission[]; nextCursor: string | null }> {
  assertCan(actor, 'forms.read')
  const size = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 200) : 50
  const after = cursor == null ? undefined : decodeCursor(cursor)
  const rows = await on(client)
    .select()
    .from(formSubmissions)
    .where(and(
      eq(formSubmissions.formId, formId),
      includeSpam ? undefined : eq(formSubmissions.spam, false),
      after && sql`(${formSubmissions.createdAt}, ${formSubmissions.id}) < (${sql.param(new Date(after.at), formSubmissions.createdAt)}, ${after.id})`,
    ))
    .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
    .limit(size + 1)
  const items = rows.slice(0, size).map(rowToSubmission), last = items.at(-1)
  return { items, nextCursor: rows.length > size && last ? encodeCursor(last) : null }
}

/** One message of a form, or `null`. Needs the right `forms.read`. */
export async function getSubmission(client: FormsDb, actor: Actor, formId: string, id: string): Promise<StoredSubmission | null> {
  assertCan(actor, 'forms.read')
  return find(client, formId, id)
}

export interface SubmissionChange {
  readonly action: 'submission.removed'
  readonly formId: string
  readonly id: string
  readonly userId: string
  readonly at: Date
}

export interface DeleteSubmissionOptions {
  /** Returns queries of yours, for example for an audit log. They are saved together with the change, or not at all. */
  onChange?(change: SubmissionChange): readonly SQLWrapper[]
}

/** Deletes one message of a form. Needs the right `forms.delete`. */
export async function deleteSubmission(client: FormsDb, actor: Actor, formId: string, id: string, { onChange }: DeleteSubmissionOptions = {}): Promise<void> {
  assertCan(actor, 'forms.delete')
  if (!UUID_RE.test(id)) return
  const db = on(client), remove = (q: Querier<FormsSchema>) => q.delete(formSubmissions).where(isMessage(formId, id))
  if (!onChange) {
    await remove(db)
    return
  }
  const queries = () => onChange({ action: 'submission.removed', formId, id, userId: actor.userId, at: new Date() })
  if (isD1Client(client)) {
    if (!await find(client, formId, id)) return
    try {
      await client.batch([
        client.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM form_submissions WHERE id = ${id} AND form_id = ${formId}) THEN 1 ELSE json_extract('not-json', '$') END AS ok`),
        client.prepare(remove(db)), ...queries().map((query) => client.prepare(query)),
      ])
    } catch (error) {
      // Somebody else was faster, and theirs is the change to tell.
      if (!isD1BatchError(error) || !error.detail.includes('malformed JSON') || await find(client, formId, id)) throw error
    }
    return
  }
  if (!supportsPostgresTransactions(db)) throw new TypeError('this database client has no transactions. For Neon, use neon(url, schema) from @openprim/db/neon. For another Drizzle client that has them, use fromDrizzle(client) from @openprim/db')
  await db.transaction(async (tx) => {
    const removed = await remove(tx).returning({ id: formSubmissions.id })
    if (removed.length > 0) for (const query of queries()) await tx.execute(query)
  })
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
