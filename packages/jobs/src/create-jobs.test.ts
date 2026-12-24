import type { StandardSchemaV1 } from '@standard-schema/spec'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { pglite } from '@openprim/db/pglite'
import { d1 as openprimD1, type PortableQuerier } from '@openprim/db/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { createJobs, jobsSchema, jobsTable, pushSchema, TerminalJobError, type JobResult } from './index.js'
import { insertOutboxRow, outboxSchema, outboxTable, pushSchema as pushOutbox } from './outbox.js'

const schema = { ...jobsSchema, ...outboxSchema }
type Db = ReturnType<typeof pglite<typeof schema>>

/** Takes `{ n }`, and answers with the double, so a test sees whether it ran once. */
const doubled: StandardSchemaV1<{ n: number }, number> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value: unknown) => typeof (value as { n?: unknown } | null)?.n === 'number'
      ? { value: (value as { n: number }).n * 2 }
      : { issues: [{ message: 'not a number', path: ['n'] }] },
  },
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

const MINUTE = 60_000
/** Moves the clock that jobs are compared with. */
const later = (ms: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms })

async function postgres() {
  const db = pglite(schema)
  return { db, stop: () => db.$client.close() }
}
async function d1() {
  const { binding, stop } = await startD1()
  return { db: openprimD1(binding, schema) as unknown as Db, stop }
}

describe.each([['Postgres', postgres], ['D1', d1]] as const)('jobs on %s', (name, open) => {
  let db: Db
  let stop: (() => Promise<void>) | undefined
  let work: (n: number, attempt: number) => JobResult | Promise<JobResult>
  const ran: { n: number; id: string; attempt: number }[] = []
  const errors: unknown[] = []

  const create = (options: { maxSeconds?: number; tries?: number } = {}) => createJobs({
    db,
    maxSeconds: options.maxSeconds,
    handlers: {
      double: { schema: doubled, tries: options.tries, run: (n, { id, attempt }) => { ran.push({ n, id, attempt }); return work(n, attempt) } },
    },
    onError: (error, job) => { errors.push([error, job]) },
  })
  const row = async (id: string) => (await db.select().from(jobsTable).where(eq(jobsTable.id, id)))[0]!

  beforeAll(async () => {
    ({ db, stop } = await open())
    await pushSchema(db as PortableQuerier<typeof schema>)
    await pushSchema(db as PortableQuerier<typeof schema>) // can run again
  }, 60_000)
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM jobs`)
    ran.length = 0
    errors.length = 0
    work = () => {}
  })
  afterAll(async () => stop?.())

  it('notices a table with the name of ours that is not ours', async () => {
    const other = await open()
    try {
      // It has the columns of our index, so only the look at the others tells.
      await other.db.execute(sql`CREATE TABLE jobs (id integer PRIMARY KEY, status text, scheduled_for text)`)
      await expect(pushSchema(other.db as PortableQuerier<typeof schema>)).rejects.toThrow()
      await expect(other.db.execute(sql`DROP INDEX jobs_due_idx`)).rejects.toThrow()
    } finally {
      await other.stop()
    }
  }, 60_000)

  it('runs a job right after it was added, once, with what its schema made of the data', async () => {
    const jobs = create()
    const id = await jobs.add(db, 'double', { n: 2 })
    expect(await row(id)).toMatchObject({ type: 'double', payload: { n: 2 }, status: 'pending', attempts: 0, maxAttempts: 5 })
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    expect(ran).toEqual([{ n: 4, id, attempt: 1 }])
    expect(await row(id)).toMatchObject({ status: 'completed', processedAt: expect.any(Date), lastError: null })
    expect(await jobs.run()).toEqual({ done: 0, failed: 0 })
    expect(await jobs.nextDue()).toBeNull()
  })

  it('runs everything that is due, in order, and stops at a limit', async () => {
    const jobs = create()
    for (const n of [3, 1, 2]) await jobs.add(db, 'double', { n }, { at: new Date(Date.now() - n * MINUTE) })
    expect(await jobs.run({ limit: 2 })).toEqual({ done: 2, failed: 0 })
    expect(ran.map(({ n }) => n)).toEqual([6, 4])
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
  })

  it('waits for the time that you give, and says when that is', async () => {
    const jobs = create()
    const at = new Date(Date.now() + 5 * MINUTE)
    await jobs.add(db, 'double', { n: 9 }, { at: new Date(at.getTime() + MINUTE) })
    await jobs.add(db, 'double', { n: 1 }, { at })
    expect(await jobs.run()).toEqual({ done: 0, failed: 0 })
    expect(await jobs.nextDue()).toEqual(at)
    later(5 * MINUTE)
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    expect(ran.map(({ n }) => n)).toEqual([2])
  })

  it('refuses data that does not fit when it is added, and a type that nobody knows', async () => {
    const jobs = create()
    await expect(jobs.add(db, 'double', { n: 'x' } as never)).rejects.toMatchObject({ code: 'JOB_PAYLOAD_INVALID', message: 'the data does not fit: n' })
    await expect(jobs.add(db, 'other' as 'double', { n: 1 })).rejects.toMatchObject({ code: 'JOB_TYPE_UNKNOWN' })
    await expect(jobs.add(db, 'constructor' as 'double', { n: 1 })).rejects.toMatchObject({ code: 'JOB_TYPE_UNKNOWN' })
    expect(await db.select().from(jobsTable)).toEqual([])
  })

  it('refuses data that is something else once it was saved, such as a Date', async () => {
    const date: StandardSchemaV1<{ at: Date }> = { '~standard': { version: 1, vendor: 'test', validate: (value) =>
      (value as { at: unknown }).at instanceof Date ? { value: value as { at: Date } } : { issues: [{ message: 'not a date', path: ['at'] }] } } }
    const jobs = createJobs({ db, handlers: { remind: { schema: date, run: () => {} } } })
    await expect(jobs.add(db, 'remind', { at: new Date() })).rejects.toMatchObject({ code: 'JOB_PAYLOAD_INVALID', message: 'the data does not fit: at' })
  })

  it('adds a job with an ID of your own only once', async () => {
    const jobs = create()
    const id = crypto.randomUUID()
    expect([await jobs.add(db, 'double', { n: 1 }, { id }), await jobs.add(db, 'double', { n: 1 }, { id })]).toEqual([id, id])
    await jobs.run()
    await jobs.add(db, 'double', { n: 1 }, { id })
    expect(await jobs.run()).toEqual({ done: 0, failed: 0 })
    expect(ran).toHaveLength(1)
  })

  it('tries again after 2, 4, 8 and 16 minutes, and then keeps the job as failed', async () => {
    const jobs = create()
    const away = Object.assign(new Error('10.0.0.7 is away'), { code: 'ECONNREFUSED' })
    work = () => { throw away }
    const id = await jobs.add(db, 'double', { n: 1 })
    for (const minutes of [2, 4, 8, 16]) {
      expect(await jobs.run()).toEqual({ done: 0, failed: 1 })
      expect(await row(id)).toMatchObject({ status: 'pending', lastError: 'ECONNREFUSED' })
      later(minutes * MINUTE - 1000)
      expect(await jobs.run()).toEqual({ done: 0, failed: 0 })
      later(2000)
    }
    expect(await jobs.run()).toEqual({ done: 0, failed: 1 })
    expect(await row(id)).toMatchObject({ status: 'failed', attempts: 5, failedAt: expect.any(Date) })
    expect(ran.map(({ attempt }) => attempt)).toEqual([1, 2, 3, 4, 5])
    expect(errors).toEqual([1, 2, 3, 4, 5].map((attempt) => [away, { id, type: 'double', attempt, final: attempt === 5 }]))
    expect(await jobs.nextDue()).toBeNull()
  })

  it('waits 2 minutes after a first failure, also when the job ran often before or was given new tries', async () => {
    const jobs = create()
    const id = await jobs.add(db, 'double', { n: 1 })
    const no = () => { throw new Error('no') }
    const wait = async () => (await row(id)).scheduledFor.getTime() - Date.now()
    for (let turn = 0; turn < 20; turn++) {
      work = () => ({ again: new Date(0) })
      expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
      later(5)
    }
    work = no
    expect(await jobs.run()).toEqual({ done: 0, failed: 1 })
    expect(await wait()).toBe(2 * MINUTE)

    later(3 * MINUTE)
    work = () => { throw new TerminalJobError('gone') }
    await jobs.run()
    expect(await jobs.retry(id)).toBe(true)
    work = no
    expect(await jobs.run()).toEqual({ done: 0, failed: 1 })
    expect(await wait()).toBe(2 * MINUTE)
  })

  it('never waits longer than a day', async () => {
    const jobs = create({ tries: 60 })
    const id = await jobs.add(db, 'double', { n: 1 })
    await db.update(jobsTable).set({ attempts: 58 }).where(eq(jobsTable.id, id))
    later(0)
    work = () => { throw new Error('no') }
    expect(await jobs.run()).toEqual({ done: 0, failed: 1 })
    expect((await row(id)).scheduledFor.getTime() - Date.now()).toBe(24 * 60 * MINUTE)
  })

  it('has as many tries as you say, and ends at once when another try can not help', async () => {
    work = () => { throw new Error('no') }
    const id = await create({ tries: 1 }).add(db, 'double', { n: 1 })
    await create().run()
    expect(await row(id)).toMatchObject({ status: 'failed', attempts: 1 })
    work = () => { throw new TerminalJobError('gone') }
    const gone = await create().add(db, 'double', { n: 1 })
    await create().run()
    expect(await row(gone)).toMatchObject({ status: 'failed', attempts: 1, lastError: 'TerminalJobError' })
  })

  it('keeps broken data as failed, and gives a type that nobody knows time for a new version', async () => {
    const jobs = create()
    const saved = async (type: string, payload: unknown) => {
      const [added] = await db.insert(jobsTable).values({ id: crypto.randomUUID(), type, payload, scheduledFor: new Date(), createdAt: new Date() }).returning()
      return added!.id
    }
    const [broken, unknown] = [await saved('double', { n: null }), await saved('tomorrow', {})]
    expect(await jobs.run()).toEqual({ done: 0, failed: 2 })
    expect(ran).toEqual([])
    expect(await row(broken)).toMatchObject({ status: 'failed', payload: { n: null }, lastError: 'JOB_PAYLOAD_INVALID' })
    expect(await row(unknown)).toMatchObject({ status: 'pending', attempts: 1, lastError: 'JOB_TYPE_UNKNOWN' })
  })

  it('lists failed jobs, newest first and page by page, and gives one of them new tries', async () => {
    const jobs = create()
    work = () => { throw new TerminalJobError('no') }
    const ids: string[] = []
    for (const n of [1, 2, 3]) {
      later(1000)
      ids.unshift(await jobs.add(db, 'double', { n }))
    }
    await jobs.run()
    const first = await jobs.failed({ limit: 2 })
    expect(first.items.map(({ id }) => id)).toEqual(ids.slice(0, 2))
    expect(first.items[0]).toEqual({
      id: ids[0], type: 'double', data: { n: 3 }, attempts: 1, error: 'TerminalJobError', createdAt: expect.any(Date), failedAt: expect.any(Date),
    })
    expect(await jobs.failed({ limit: 2, cursor: first.nextCursor })).toMatchObject({ items: [{ id: ids[2] }], nextCursor: null })

    work = () => {}
    expect(await jobs.retry(ids[0]!)).toBe(true)
    expect(await jobs.retry(ids[0]!)).toBe(false)
    expect(await row(ids[0]!)).toMatchObject({ status: 'pending', attempts: 1, maxAttempts: 6, failedAt: null })
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    expect(await jobs.retry(ids[0]!)).toBe(false)
    expect(await jobs.retry(crypto.randomUUID())).toBe(false)
  })

  it('takes a job back only when it has never started', async () => {
    const jobs = create()
    const id = await jobs.add(db, 'double', { n: 1 })
    expect(await jobs.cancel(db, id)).toBe(true)
    expect(await jobs.cancel(db, id)).toBe(false)
    expect(await jobs.run()).toEqual({ done: 0, failed: 0 })
    expect(await row(id)).toMatchObject({ status: 'cancelled' })

    const running = await jobs.add(db, 'double', { n: 1 })
    let whileItRuns: boolean | undefined
    work = async () => { whileItRuns = await jobs.cancel(db, running); throw new Error('later') }
    await jobs.run()
    expect(whileItRuns).toBe(false)
    expect(await jobs.cancel(db, running)).toBe(false) // it was tried, and may have done something
  })

  it('runs again when the handler asks for it, as often as it likes, and not as a failure', async () => {
    const jobs = create({ tries: 1 })
    const id = await jobs.add(db, 'double', { n: 1 })
    for (let turn = 1; turn <= 3; turn++) {
      const again = new Date(Date.now() + MINUTE)
      work = () => ({ again })
      expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
      expect(await jobs.nextDue()).toEqual(again)
      later(MINUTE + 1)
    }
    // A time that has passed means as soon as possible, and still not twice in one run.
    work = () => ({ again: new Date(0) })
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    work = () => {}
    later(5)
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    expect(await row(id)).toMatchObject({ status: 'completed', lastError: null })
    expect(errors).toEqual([])
  })

  it('is done when the handler returns something else, such as the answer of a provider', async () => {
    const jobs = create()
    const id = await jobs.add(db, 'double', { n: 1 })
    work = () => ({ id: 'mail-1' }) as never
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    expect(await row(id)).toMatchObject({ status: 'completed' })
  })

  it('counts a try as failed when it wants to run again at a time that is none', async () => {
    const jobs = create()
    const id = await jobs.add(db, 'double', { n: 1 })
    work = () => ({ again: new Date(Number.NaN) })
    expect(await jobs.run()).toEqual({ done: 0, failed: 1 })
    expect(await row(id)).toMatchObject({ status: 'pending', attempts: 1, lastError: 'TypeError' })
  })

  it('starts a job again when its server stopped, and the first try can not finish it any more', async () => {
    const jobs = create({ maxSeconds: 60 })
    const id = await jobs.add(db, 'double', { n: 1 })
    let finishFirst!: () => void
    let started!: () => void
    const running = new Promise<void>((resolve) => { started = resolve })
    work = () => new Promise<void>((resolve) => { finishFirst = resolve; started() })
    const first = jobs.run()
    await running
    expect(await jobs.run()).toEqual({ done: 0, failed: 0 }) // it still has its time

    later(61_000)
    work = () => { throw new Error('second try') }
    expect(await jobs.run()).toEqual({ done: 0, failed: 1 })
    finishFirst()
    await first
    expect(await row(id)).toMatchObject({ status: 'pending', attempts: 2, lastError: 'Error' })
    expect(console.warn).toHaveBeenCalledWith(`the job double (${id}) took longer than 60 seconds and has started again`)
  })

  it('keeps a job as failed when its last try never came to an end', async () => {
    const jobs = create({ maxSeconds: 60 })
    const id = await jobs.add(db, 'double', { n: 1 })
    await db.update(jobsTable).set({ attempts: 5 }).where(eq(jobsTable.id, id))
    expect(await jobs.run()).toEqual({ done: 0, failed: 1 })
    expect(ran).toEqual([])
    expect(await row(id)).toMatchObject({ status: 'failed', lastError: 'JOB_TIMED_OUT' })
  })

  it('says something in the log when you have no onError, and nothing about the data', async () => {
    const jobs = createJobs({ db, handlers: { double: { schema: doubled, run: () => { throw new Error('ann@example.com') } } } })
    const id = await jobs.add(db, 'double', { n: 1 })
    await jobs.run()
    expect(vi.mocked(console.error).mock.calls).toEqual([[`the job double (${id}) failed: Error`]])
  })

  if (name === 'D1') it('is saved in a batch with your own data, or not at all', async () => {
    const client = db as unknown as ReturnType<typeof openprimD1<typeof schema>>
    const jobs = create()
    const { id, sql: insert } = await jobs.statement('double', { n: 1 })
    await expect(client.batch([client.prepare(insert), client.prepare(sql`SELECT json_extract('no', '$')`)])).rejects.toThrow()
    expect(await db.select().from(jobsTable)).toEqual([])
    await client.batch([client.prepare(insert)])
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    expect(ran).toEqual([{ n: 2, id, attempt: 1 }])
    expect(() => createJobs({ db, handlers: {}, outbox: true })).toThrow('only on Postgres')
  })
  else it('is saved in a transaction with your own data, or not at all', async () => {
    const jobs = create()
    await expect(db.transaction(async (tx) => {
      await jobs.add(tx, 'double', { n: 1 })
      throw new Error('undo')
    })).rejects.toThrow('undo')
    expect(await db.select().from(jobsTable)).toEqual([])
    await db.transaction((tx) => jobs.add(tx, 'double', { n: 1 }))
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
  })
})

describe('what waits in the tables of an earlier version', () => {
  let db: Db
  beforeEach(async () => {
    db = pglite(schema)
    // Tables and rows as they are there, without the new index.
    await db.execute(sql.raw(`CREATE TABLE jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), type text NOT NULL, payload jsonb NOT NULL, status text NOT NULL DEFAULT 'pending',
      scheduled_for timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL DEFAULT 5,
      last_error text, created_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz, failed_at timestamptz)`))
    await db.execute(sql.raw(`CREATE TABLE job_lease (job_id uuid PRIMARY KEY REFERENCES jobs(id), token uuid NOT NULL, worker_id text NOT NULL,
      created_at timestamptz(3) NOT NULL, expires_at timestamptz(3) NOT NULL)`))
    await pushSchema(db)
    await pushOutbox(db)
  })
  afterEach(async () => { await db.$client.close() })

  function recorder(options: { outbox?: boolean } = {}) {
    const ran: [string, unknown][] = []
    return { ran, jobs: createJobs({ db, handlers: { mail: { schema: doubled, run: (n, { id }) => { ran.push([id, n]) } } }, ...options }) }
  }
  const insert = async (values: string) => (await db.execute(sql.raw(`INSERT INTO jobs ${values} RETURNING id`)))[0]!.id as string

  it('notices an outbox that is not ours', async () => {
    await db.execute(sql`DROP TABLE outbox`)
    await db.execute(sql`CREATE TABLE outbox (id integer PRIMARY KEY, message text)`)
    await expect(pushOutbox(db)).rejects.toMatchObject({ cause: { code: '42703' } })
  })

  it('runs jobs that wait, with the tries that they have left', async () => {
    const fresh = await insert(`(type, payload, scheduled_for) VALUES ('mail', '{"n":1}', '2026-01-01T00:00:00.123456Z')`)
    const tried = await insert(`(type, payload, attempts, last_error, scheduled_for) VALUES ('mail', '{"n":2}', 4, 'JOB_HANDLER_FAILED', now() - interval '1 minute')`)
    await insert(`(type, payload, status) VALUES ('mail', '{"n":3}', 'completed'), ('mail', '{"n":4}', 'failed')`)
    const { jobs, ran } = recorder()
    expect(await jobs.nextDue()).toEqual(new Date('2026-01-01T00:00:00.123Z'))
    expect(await jobs.run()).toEqual({ done: 2, failed: 0 })
    expect(ran).toEqual([[fresh, 2], [tried, 4]])
    expect((await jobs.failed()).items).toMatchObject([{ data: { n: 4 } }])
  })

  it('gives jobs that were running their time, with a lease or without, and then starts them again', async () => {
    const [plain, leased, finished] = [1, 2, 3].map((n) => insert(`(type, payload, status, scheduled_for) VALUES ('mail', '{"n":${n}}', 'processing', now() - interval '${n} minutes')`))
    await db.execute(sql`INSERT INTO job_lease VALUES (${await leased}, gen_random_uuid(), 'worker', now() - interval '1 hour', now() - interval '1 minute')`)
    await Promise.all([plain, finished])
    const { jobs, ran } = recorder()
    expect((await jobs.nextDue())!.getTime()).toBeLessThan(Date.now())
    expect(await jobs.run()).toEqual({ done: 0, failed: 0 })
    expect(await jobs.cancel(db, (await plain)!)).toBe(false) // it may be running
    // The old server comes to its end meanwhile. With a lease, it completes a job only when that still says `processing`.
    const rows = await db.execute(sql`UPDATE jobs SET status = 'completed', processed_at = now() WHERE id = ${await finished} AND status = 'processing' RETURNING id`)
    expect(rows).toHaveLength(1)
    later(16 * MINUTE)
    expect(await jobs.run()).toEqual({ done: 2, failed: 0 })
    expect(ran.map(([id]) => id).sort()).toEqual([await plain, await leased].sort())
  })

  it('runs what waits in the outbox when you say so, with the same ID, and leaves the row there as processed', async () => {
    const add = (payload: unknown, more = {}, eventType = 'mail') => insertOutboxRow(db, { aggregateType: 'order', aggregateId: 'o-1', eventType, payload, ...more })
    const fresh = await add({ n: 1 })
    // An app can note every failed try here, and still count the row as waiting.
    const tried = await add({ n: 2 }, { failedAt: new Date(), retryCount: 40, lastError: 'away' })
    await add({ n: 3 }, { processedAt: new Date() })
    const foreign = await add({ n: 4 }, {}, 'of somebody else')

    const without = recorder()
    expect(await without.jobs.nextDue()).toBeNull()
    expect(await without.jobs.run()).toEqual({ done: 0, failed: 0 })

    const { jobs, ran } = recorder({ outbox: true })
    expect((await jobs.nextDue())!.getTime()).toBeLessThanOrEqual(Date.now() + 1000)
    expect(await jobs.run()).toEqual({ done: 2, failed: 0 })
    expect(ran.map(([id]) => id).sort()).toEqual([fresh.id, tried.id].sort())
    expect(await jobs.run()).toEqual({ done: 0, failed: 0 })
    expect(await jobs.nextDue()).toBeNull()

    const rows = await db.select().from(outboxTable)
    expect(rows).toHaveLength(4)
    expect(rows.filter(({ processedAt }) => processedAt === null).map(({ id }) => id)).toEqual([foreign.id])
    // What still writes there runs, too.
    const next = await add({ n: 5 })
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    expect(ran.at(-1)).toEqual([next.id, 10])
  })

  it('tries what waits in the outbox as often as its handler says', async () => {
    const event = (eventType: string) => insertOutboxRow(db, { aggregateType: 'order', aggregateId: 'o-1', eventType, payload: { n: 1 } })
    const [once, often] = [await event('once'), await event('often')]
    const run = () => { throw new Error('no') }
    const jobs = createJobs({ db, outbox: true, handlers: { once: { schema: doubled, tries: 1, run }, often: { schema: doubled, run } } })
    expect(await jobs.run()).toEqual({ done: 0, failed: 2 })
    expect((await jobs.failed()).items).toMatchObject([{ id: once.id, attempts: 1 }])
    expect(await db.select().from(jobsTable).where(eq(jobsTable.id, often.id))).toMatchObject([{ status: 'pending', maxAttempts: 5 }])
  })
})
