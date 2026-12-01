import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { type TransactionalDatabase } from '@openprim/db'
import { createPgliteClient } from '@openprim/db/pglite'
import { jobsTable } from './db-poll.js'
import { JobRunnerDO } from './do-runner.js'
import { createJobRegistry } from './index.js'
import { claimJobLeases, jobLeasesTable, leasedJobsSchema, pushJobLeasesSchema } from './leased-poll.js'
import { insertRetryJob, nextRetryWakeAt, runRetryJob } from './retry.js'

const worker = { workerId: 'retry-worker', leaseSeconds: 60 }
const event = { type: 'order.changed', payload: { orderId: 'example' } }
let db: ReturnType<typeof createPgliteClient<typeof leasedJobsSchema>>

beforeAll(async () => {
  db = createPgliteClient({ schema: leasedJobsSchema })
  await db.execute(sql`CREATE TABLE jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), type text NOT NULL, payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending', scheduled_for timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL DEFAULT 0, max_attempts integer NOT NULL DEFAULT 5, last_error text,
    created_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz, failed_at timestamptz
  )`)
  await db.execute(sql`CREATE TABLE source_record (id text PRIMARY KEY)`)
  await db.execute(sql`CREATE TABLE retry_transition (scheduled_for timestamptz NOT NULL)`)
  await db.execute(sql`CREATE FUNCTION record_retry() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO retry_transition VALUES (NEW.scheduled_for);
      RETURN NEW;
    END;
  $$`)
  await db.execute(sql`CREATE TRIGGER record_retry AFTER UPDATE OF attempts, scheduled_for
    ON jobs FOR EACH ROW EXECUTE FUNCTION record_retry()`)
  await pushJobLeasesSchema(db)
})
beforeEach(async () => { await db.execute(sql`TRUNCATE jobs, job_lease, source_record, retry_transition`) })
afterAll(async () => { await db?.$client.close() })

it('commits a retry delivery with its source write and rolls both back on rejection', async () => {
  const abort = new Error('reject source change')
  await expect(db.transaction(async tx => {
    await tx.execute(sql`INSERT INTO source_record VALUES ('example')`)
    await insertRetryJob(tx, event)
    throw abort
  })).rejects.toBe(abort)
  expect(await db.select().from(jobsTable)).toEqual([])
  expect((await db.execute(sql`SELECT id FROM source_record`)).rows).toEqual([])

  const written = await db.transaction(async tx => {
    await tx.execute(sql`INSERT INTO source_record VALUES ('example')`)
    return insertRetryJob(tx, event)
  })
  expect(written).toMatchObject({ ...event, status: 'pending', attempts: 0 })
  expect((await db.execute(sql`SELECT id FROM source_record`)).rows).toEqual([{ id: 'example' }])
  await expect(db.transaction(tx => insertRetryJob(tx, { ...event, scheduledFor: new Date(NaN) })))
    .rejects.toMatchObject({ code: 'JOB_LEASE_INVALID_INPUT', field: 'scheduledFor' })
})

it('recovers abandoned claims at expiry and reports their persisted backoff', async () => {
  expect(await nextRetryWakeAt(db)).toBeNull()
  const original = await db.transaction(tx => insertRetryJob(tx, event))
  const [active] = await db.transaction(tx => claimJobLeases(tx, { ...worker, limit: 1 }))
  expect(await nextRetryWakeAt(db)).toEqual(active!.lease.expiresAt)

  await db.update(jobLeasesTable).set({
    createdAt: sql`clock_timestamp() - interval '120 seconds'`,
    expiresAt: sql`clock_timestamp() - interval '1 second'`,
  }).where(eq(jobLeasesTable.jobId, original.id))
  const execute = vi.fn(async () => {})
  const before = Date.now()
  expect(await runRetryJob(db, worker, execute)).toEqual({ status: 'idle' })
  expect(execute).not.toHaveBeenCalled()
  const [recovered] = await db.select().from(jobsTable)
  expect(recovered).toMatchObject({ id: original.id, status: 'pending', attempts: 1, lastError: 'JOB_LEASE_EXPIRED' })
  expect(recovered!.scheduledFor.getTime()).toBeGreaterThanOrEqual(before + 120_000)
  const wake = (await nextRetryWakeAt(db))!.getTime()
  const due = recovered!.scheduledFor.getTime()
  expect(wake).toBeGreaterThanOrEqual(due)
  expect(wake).toBeLessThanOrEqual(due + 1)
})

it('keeps the terminal attempt limit even when the handler requests a later deadline', async () => {
  const job = await db.transaction(tx => insertRetryJob(tx, { ...event, maxAttempts: 1 }))
  const retryAt = new Date(Date.now() + 60_000)
  const result = await runRetryJob(db, worker, async () => ({ errorCode: 'SOURCE_UNAVAILABLE', retryAt }))
  expect(result).toEqual({ status: 'failed', jobId: job.id })
  expect(await nextRetryWakeAt(db)).toBeNull()
  const [failed] = await db.select().from(jobsTable)
  expect(failed).toMatchObject({ id: job.id, attempts: 1, status: 'failed', lastError: 'SOURCE_UNAVAILABLE' })
})

it('keeps provider execution outside a caller transaction', async () => {
  await db.transaction(tx => insertRetryJob(tx, event))
  const execute = vi.fn(async () => {})
  await expect(db.transaction(tx => runRetryJob(tx as unknown as TransactionalDatabase<typeof leasedJobsSchema>, worker, execute)))
    .rejects.toMatchObject({ code: 'JOB_LEASE_INVALID_INPUT', field: 'db' })
  expect(execute).not.toHaveBeenCalled()
  expect((await db.select().from(jobsTable))[0]?.status).toBe('pending')
})

it('completes a successful attempt and falls back to native backoff on a thrown handler error', async () => {
  const job = await db.transaction(tx => insertRetryJob(tx, event))
  const result = await runRetryJob(db, worker, async () => { throw new Error('private provider response') })
  expect(result).toMatchObject({ status: 'retry', jobId: job.id, retryAt: expect.any(Date) })
  expect((await db.select().from(jobsTable))[0]).toMatchObject({ status: 'pending', attempts: 1, lastError: 'JOB_HANDLER_FAILED' })
  await db.update(jobsTable).set({ scheduledFor: new Date(Date.now() - 5000) }).where(eq(jobsTable.id, job.id))
  await expect(runRetryJob(db, worker, async () => {})).resolves.toEqual({ status: 'completed', jobId: job.id })
  expect(await nextRetryWakeAt(db)).toBeNull()
})

it('arms only the persisted due time and leaves an empty runner idle', async () => {
  const retryAt = new Date(Date.now() + 600_000)
  const handler = vi.fn(async () => ({ errorCode: 'SOURCE_UNAVAILABLE', retryAt }))
  let nextAlarm: number | null = null
  const setAlarm = vi.fn(async (at: number | Date) => { nextAlarm = typeof at === 'number' ? at : at.getTime() })
  const getAlarm = async () => nextAlarm
  class RetryAlarm extends JobRunnerDO<Record<string, never>> {
    protected async pullNext(): Promise<null> { return null }
    protected async hasBacklog(): Promise<boolean> { return false }
    protected override async nextDueAt(): Promise<number | null> {
      return (await nextRetryWakeAt(db))?.getTime() ?? null
    }
    protected override async runNext(): Promise<void> {
      await runRetryJob(db, worker, async ({ job }) => {
        const [committed] = await db.select().from(jobsTable).where(eq(jobsTable.id, job.id))
        expect(committed?.status).toBe('processing')
        return handler()
      })
    }
  }
  const runner = new RetryAlarm({ setAlarm, getAlarm }, createJobRegistry(), {})
  const fire = async () => { nextAlarm = null; await runner.alarm() }
  await fire()
  expect(setAlarm).not.toHaveBeenCalled()

  const original = await db.transaction(tx => insertRetryJob(tx, { ...event, scheduledFor: new Date(Date.now() - 5000) }))
  const firstWake = await nextRetryWakeAt(db)
  await runner.nudge(firstWake!)
  await fire()
  expect(handler).toHaveBeenCalledOnce()
  expect(setAlarm.mock.calls).toEqual([[firstWake!.getTime()], [retryAt.getTime()]])
  expect((await db.execute(sql`SELECT scheduled_for FROM retry_transition`)).rows).toHaveLength(1)
  const [pending] = await db.select().from(jobsTable)
  expect(pending).toMatchObject({ id: original.id, attempts: 1, status: 'pending', scheduledFor: retryAt })
  expect(await runRetryJob(db, worker, handler)).toEqual({ status: 'idle' })
  expect(handler).toHaveBeenCalledOnce()
  expect(await nextRetryWakeAt(db)).toEqual(retryAt)
})
