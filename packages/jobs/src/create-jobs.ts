import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { and, desc, eq, inArray, isNull, lt, sql, type SQL } from 'drizzle-orm'
import { checkJob, codeOf, isFinal, JobRejectedError, report, runJob, type JobHandlers, type JobResult, type OnJobError } from './handlers.js'
import { outboxTable } from './outbox.js'
import { jobsTable, type JobRow } from './schema.js'

export type JobsOptions<Schemas extends Record<string, StandardSchemaV1>, S extends Record<string, unknown>> = {
  /** Your Postgres, with or without transactions, or a D1 client. */
  db: PortableQuerier<S>
  handlers: JobHandlers<Schemas>
  /** Gets every failed try. Without it, the type, the ID and the code of the error go to the log. */
  onError?: OnJobError
  /**
   * How long one job may take. After that, it counts as stopped in the middle, and starts again. 900 seconds unless you say otherwise, which
   * is as long as a Worker lives.
   */
  maxSeconds?: number
  /**
   * Also runs what waits in the table `outbox`, which earlier versions of this package filled. Only events with a handler are taken, and
   * each keeps its ID.
   */
  outbox?: boolean
}

export type AddOptions = {
  /** Not before this time. */
  at?: Date
  /** A UUID of your own. A job with this ID is added only once. */
  id?: string
}

export type FailedJob = {
  id: string
  type: string
  data: unknown
  /** How often it was started. */
  attempts: number
  /** The code or the name of the last error. */
  error: string | null
  createdAt: Date
  failedAt: Date | null
}

export type Jobs<Schemas extends Record<string, StandardSchemaV1> = Record<string, StandardSchemaV1>> = {
  /** Saves a job and gives you its ID. In your own transaction, it is saved together with your data or not at all. */
  add<Type extends keyof Schemas & string, S extends Record<string, unknown>>(
    db: PortableQuerier<S>, type: Type, data: StandardSchemaV1.InferInput<Schemas[Type]>, options?: AddOptions,
  ): Promise<string>
  /** The same as a statement, for `batch` of a D1 client, which has no transactions: `db.prepare(sql)`. */
  statement<Type extends keyof Schemas & string>(
    type: Type, data: StandardSchemaV1.InferInput<Schemas[Type]>, options?: AddOptions,
  ): Promise<{ id: string; sql: SQL }>
  /** Takes a job back. False when it has started, or was tried before. */
  cancel<S extends Record<string, unknown>>(db: PortableQuerier<S>, id: string): Promise<boolean>
  /** Runs everything that is due, one after the other. Several servers can do this at the same time. `limit` stops earlier. */
  run(options?: { limit?: number }): Promise<{ done: number; failed: number }>
  /** When the next job is due, for a timer. Null when none waits. */
  nextDue(): Promise<Date | null>
  /** The jobs that are not tried any more, newest first. */
  failed(options?: { limit?: number; cursor?: string | null }): Promise<{ items: FailedJob[]; nextCursor: string | null }>
  /** Gives a failed job 5 more tries, from now on. False when it has not failed. */
  retry(id: string): Promise<boolean>
}

const TRIES = 5
const A_DAY_IN_MINUTES = 24 * 60
/**
 * An earlier version marked the jobs that it was running as `processing`. They get as long as every other job before they start again, and
 * keep that mark until then, because the old server only completes a job that has it.
 */
const TAKEN_OVER = 'JOB_TAKEN_OVER'
const WAITING = ['pending', 'processing']

export function createJobs<Schemas extends Record<string, StandardSchemaV1>, S extends Record<string, unknown>>(
  { db: client, handlers, onError, maxSeconds = 900, outbox = false }: JobsOptions<Schemas, S>,
): Jobs<Schemas> {
  if (!(maxSeconds > 0)) throw new TypeError('maxSeconds has to be more than 0')
  const onD1 = isD1Client(client)
  if (outbox && onD1) throw new TypeError('the outbox of earlier versions was only on Postgres')
  // The queries mean the same on Postgres and D1, so they are written once, with the types of PostgreSQL.
  const db = client as Querier<S>
  const known = handlers as unknown as JobHandlers
  const triesOf = (type: string) => (Object.hasOwn(known, type) ? known[type]!.tries : undefined) ?? TRIES
  const waitsInOutbox = and(isNull(outboxTable.processedAt), inArray(outboxTable.eventType, Object.keys(handlers)))

  /** One statement, so that a second server finds it either taken or not. */
  async function takeFromOutbox(): Promise<void> {
    const types = Object.keys(handlers)
    if (types.length === 0) return
    const tries = sql.join(types.map((type) => sql`when ${type} then ${triesOf(type)}::integer`), sql` `)
    await db.execute(sql`
      with waiting as (select ${outboxTable.id} from ${outboxTable} where ${waitsInOutbox} for update skip locked),
      taken as (update ${outboxTable} set processed_at = now() where ${outboxTable.id} in (select id from waiting) returning *)
      insert into ${jobsTable} (id, type, payload, status, scheduled_for, attempts, max_attempts, created_at)
      select id, event_type, payload, 'pending', least(created_at, ${new Date().toISOString()}::timestamptz), 0, case event_type ${tries} end, created_at from taken
      on conflict (id) do nothing`)
  }

  /**
   * Takes the next job that is due. It stays `pending` and is due again when its time is over, so a job whose server stopped comes back by
   * itself. `attempts` says which try this is, and only that try can finish it.
   */
  async function take(dueBefore: Date): Promise<JobRow | undefined> {
    const due = db.select({ id: jobsTable.id }).from(jobsTable)
      .where(and(inArray(jobsTable.status, WAITING), lt(jobsTable.scheduledFor, dueBefore))).orderBy(jobsTable.scheduledFor).limit(1)
    const next = onD1 ? due : due.for('update', { skipLocked: true })
    const mark = sql.raw(`'${TAKEN_OVER}'`)
    const runsElsewhere = sql`${jobsTable.status} = 'processing' and coalesce(${jobsTable.lastError}, '') <> ${mark}`
    const [row] = await db.update(jobsTable).set({
      status: sql`case when ${runsElsewhere} then 'processing' else 'pending' end`,
      attempts: sql`case when ${runsElsewhere} then ${jobsTable.attempts} else ${jobsTable.attempts} + 1 end`,
      lastError: sql`case when ${runsElsewhere} then ${mark} end`,
      scheduledFor: new Date(Date.now() + maxSeconds * 1000),
    }).where(eq(jobsTable.id, sql`${next}`)).returning()
    return row
  }

  /** Changes a job that this try still has. Once its time is over, it belongs to the next one. */
  async function settle(row: JobRow, set: Partial<typeof jobsTable.$inferInsert>): Promise<void> {
    const changed = await db.update(jobsTable).set(set)
      .where(and(eq(jobsTable.id, row.id), eq(jobsTable.status, 'pending'), eq(jobsTable.attempts, row.attempts))).returning({ id: jobsTable.id })
    if (changed.length === 0) console.warn(`the job ${row.type} (${row.id}) took longer than ${maxSeconds} seconds and has started again`)
  }

  /** 2, 4, 8 minutes and so on. `attempts` also counts what was no failure, so this goes by the tries that are left. */
  function waitingTime({ type, attempts, maxAttempts }: JobRow): number {
    const failures = Math.max(1, triesOf(type) - (maxAttempts - attempts))
    return Math.min(2 ** failures, A_DAY_IN_MINUTES) * 60_000
  }

  async function runOne(row: JobRow): Promise<boolean> {
    const job = { id: row.id, type: row.type, attempt: row.attempts }
    let result: JobResult
    try {
      if (row.attempts > row.maxAttempts) throw new JobRejectedError('JOB_TIMED_OUT', 'its last try never came to an end')
      const { handler, data } = await checkJob(known, row.type, row.payload)
      result = await runJob(handler, data, job)
    } catch (error) {
      const final = isFinal(error) || row.attempts >= row.maxAttempts
      await settle(row, {
        lastError: codeOf(error),
        ...(final
          ? { status: 'failed', failedAt: new Date() }
          : { scheduledFor: new Date(Date.now() + waitingTime(row)) }),
      })
      await report(onError, error, { ...job, final })
      return false
    }
    await settle(row, result
      // One more try, because this one was no failure. Never in this run, or a handler could keep it busy for ever.
      ? { scheduledFor: new Date(Math.max(result.again.getTime(), Date.now() + 1)), maxAttempts: row.maxAttempts + 1 }
      : { status: 'completed', processedAt: new Date() })
    return true
  }

  const statement: Jobs['statement'] = async (type, data, { id = crypto.randomUUID(), at = new Date() } = {}) => {
    const text = JSON.stringify(data)
    if (text === undefined) throw new TypeError('the data of a job has to be something that JSON can hold')
    // Checked the way it comes back from the database. A `Date` is a text then, and would fail in every run.
    await checkJob(known, type, JSON.parse(text))
    // Saved is what was given and not what the schema made of it, because the schema sees it again before the job runs.
    return {
      id,
      // The clock of this server, because `run` compares with it. The one of the database can be a moment ahead.
      sql: sql`insert into ${jobsTable} (id, type, payload, status, scheduled_for, attempts, max_attempts, created_at)
        values (${id}, ${type}, ${sql.param(data, jobsTable.payload)}, 'pending', ${sql.param(at, jobsTable.scheduledFor)}, 0,
          ${triesOf(type)}, ${sql.param(new Date(), jobsTable.createdAt)})
        on conflict (id) do nothing`,
    }
  }

  const jobs: Jobs = {
    statement,

    async add(tx, type, data, options) {
      const added = await statement(type, data, options)
      await (tx as unknown as Querier<Record<string, unknown>>).execute(added.sql)
      return added.id
    },

    async cancel(tx, id) {
      const cancelled = await (tx as unknown as Querier<Record<string, unknown>>).update(jobsTable).set({ status: 'cancelled', processedAt: new Date() })
        .where(and(eq(jobsTable.id, id), eq(jobsTable.status, 'pending'), eq(jobsTable.attempts, 0))).returning({ id: jobsTable.id })
      return cancelled.length > 0
    },

    async run({ limit = Infinity } = {}) {
      if (outbox) await takeFromOutbox()
      // What was due when this started. Postgres keeps more digits than JavaScript, so up to the next millisecond.
      const dueBefore = new Date(Date.now() + 1)
      const ran = { done: 0, failed: 0 }
      while (ran.done + ran.failed < limit) {
        const row = await take(dueBefore)
        if (!row) break
        if (row.lastError === TAKEN_OVER) continue
        ran[await runOne(row) ? 'done' : 'failed'] += 1
      }
      return ran
    },

    async nextDue() {
      const [job] = await db.select({ at: jobsTable.scheduledFor }).from(jobsTable)
        .where(inArray(jobsTable.status, WAITING)).orderBy(jobsTable.scheduledFor).limit(1)
      const [event] = outbox
        ? await db.select({ at: outboxTable.createdAt }).from(outboxTable).where(waitsInOutbox).orderBy(outboxTable.createdAt).limit(1)
        : []
      const times = [job, event].flatMap((each) => each ? [each.at.getTime()] : [])
      return times.length > 0 ? new Date(Math.min(...times)) : null
    },

    async failed({ limit = 50, cursor } = {}) {
      const size = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200)
      const { id, createdAt } = jobsTable
      const rows = await db.select().from(jobsTable).where(and(
        eq(jobsTable.status, 'failed'),
        cursor ? sql`(${createdAt}, ${id}) < (select ${createdAt}, ${id} from ${jobsTable} where ${id} = ${cursor})` : undefined,
      )).orderBy(desc(createdAt), desc(id)).limit(size + 1)
      const items = rows.slice(0, size).map((row) => ({
        id: row.id, type: row.type, data: row.payload, attempts: row.attempts, error: row.lastError, createdAt: row.createdAt, failedAt: row.failedAt,
      }))
      return { items, nextCursor: rows.length > size ? items.at(-1)!.id : null }
    },

    async retry(id) {
      const queued = await db.update(jobsTable)
        // `attempts` only ever grows, so that an old try can never be taken for a new one.
        .set({ status: 'pending', scheduledFor: new Date(), maxAttempts: sql`${jobsTable.attempts} + ${TRIES}`, failedAt: null })
        .where(and(eq(jobsTable.id, id), eq(jobsTable.status, 'failed'))).returning({ id: jobsTable.id })
      return queued.length > 0
    },
  }
  return jobs as Jobs<Schemas>
}
