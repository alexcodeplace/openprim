import { sql } from 'drizzle-orm'
import { getTransactionIdentity, isTransactionCapabilityError, type PostgresTransaction, type Querier, type TransactionalDatabase } from '@openprim/db'
import { jobsTable, type JobRow, type jobsSchema } from './db-poll.js'
import { claimJobLeases, completeLeasedJob, failLeasedJob, recoverExpiredJobLeases, type LeasedJob, type LeasedJobsSchema } from './leased-poll.js'
import { integrity, invalid, safely } from './leased-poll/errors.js'
import { jobLeasesTable } from './leased-poll/schema.js'
import { claimInput, integer, timestamp, uuid } from './leased-poll/validate.js'

export { JobLeaseError, isJobLeaseError, type JobLeaseErrorCode } from './leased-poll/errors.js'

export interface RetryJobInput {
  id?: string
  type: string
  payload: unknown
  scheduledFor?: Date
  maxAttempts?: number
}

export interface RetryJobWorker {
  workerId: string
  leaseSeconds: number
}

export interface RetryJobFailure {
  errorCode: string
  retryAt?: Date
}

export type RetryJobRun =
  | { status: 'idle' }
  | { status: 'completed' | 'failed'; jobId: string }
  | { status: 'retry'; jobId: string; retryAt: Date }

/** Write the delivery in the same transaction as its business change. */
export async function insertRetryJob<S extends typeof jobsSchema>(
  tx: PostgresTransaction<S>,
  input: RetryJobInput,
): Promise<JobRow> {
  getTransactionIdentity(tx)
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('input')
  const { type, payload } = input
  if (typeof type !== 'string' || !type.trim() || type.includes('\0')) invalid('type')
  if (payload === undefined) invalid('payload')
  const id = input.id === undefined ? undefined : uuid(input.id, 'id')
  const scheduledFor = input.scheduledFor === undefined ? undefined : timestamp(input.scheduledFor, 'scheduledFor')
  const maxAttempts = input.maxAttempts === undefined ? undefined : integer(input.maxAttempts, 'maxAttempts', 1, 32)

  return safely(async () => {
    const [row] = await tx.insert(jobsTable).values({ id, type, payload, scheduledFor, maxAttempts }).returning()
    integrity(row !== undefined)
    return row
  })
}

/** The first pending job or lease expiry. A single snapshot covers claim and retry transitions. */
export async function nextRetryWakeAt<S extends LeasedJobsSchema>(db: Querier<S>): Promise<Date | null> {
  return safely(async () => {
    const raw: unknown = await db.execute(sql`
      SELECT ceil(extract(epoch FROM least(
        (SELECT ${jobsTable.scheduledFor} FROM ${jobsTable}
          WHERE ${jobsTable.status} = 'pending' ORDER BY ${jobsTable.scheduledFor} LIMIT 1),
        (SELECT ${jobLeasesTable.expiresAt} FROM ${jobLeasesTable}
          JOIN ${jobsTable} ON ${jobLeasesTable.jobId} = ${jobsTable.id}
          WHERE ${jobsTable.status} = 'processing' ORDER BY ${jobLeasesTable.expiresAt} LIMIT 1)
      )) * 1000)::text AS deadline`)
    const rows: unknown = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as { rows?: unknown }).rows : undefined
    integrity(Array.isArray(rows) && rows.length === 1 && rows[0] && typeof rows[0] === 'object')
    const deadline = (rows[0] as { deadline?: unknown }).deadline
    if (deadline === null) return null
    integrity(typeof deadline === 'string' && /^-?[0-9]{1,16}$/.test(deadline))
    const millis = Number(deadline)
    const due = new Date(millis)
    integrity(Number.isSafeInteger(millis) && Number.isFinite(due.getTime()))
    return due
  })
}

/** Recover and claim once per wake. Provider work starts after the claim commits. */
export async function runRetryJob<S extends LeasedJobsSchema>(
  db: TransactionalDatabase<S>,
  worker: RetryJobWorker,
  execute: (work: LeasedJob) => Promise<void | RetryJobFailure>,
): Promise<RetryJobRun> {
  requireDatabase(db)
  const claim = claimInput({ ...worker, limit: 1 })
  if (typeof execute !== 'function') invalid('execute')
  const [work] = await db.transaction(async tx => {
    await recoverExpiredJobLeases(tx, { limit: 1 })
    return claimJobLeases(tx, claim)
  })
  if (!work) return { status: 'idle' }

  const lease = { ...work.lease }
  let failure: void | RetryJobFailure
  try {
    failure = await execute(work)
  } catch {
    failure = { errorCode: 'JOB_HANDLER_FAILED' }
  }
  if (failure === undefined) {
    await db.transaction(tx => completeLeasedJob(tx, lease))
    return { status: 'completed', jobId: lease.jobId }
  }
  if (!failure || typeof failure !== 'object' || Array.isArray(failure)) invalid('failure')
  const { errorCode, retryAt } = failure
  const deadline = retryAt === undefined ? undefined : timestamp(retryAt, 'retryAt')
  const next = await db.transaction(tx => failLeasedJob(tx, lease, errorCode, deadline))
  if (next.status === 'failed') return { status: 'failed', jobId: lease.jobId }
  return { status: 'retry', jobId: lease.jobId, retryAt: next.scheduledFor }
}

function requireDatabase<S extends LeasedJobsSchema>(db: TransactionalDatabase<S>): void {
  if (!db || typeof db.transaction !== 'function') invalid('db')
  try {
    getTransactionIdentity(db as unknown as PostgresTransaction<S>)
  } catch (error) {
    if (isTransactionCapabilityError(error)) return
    throw error
  }
  invalid('db')
}
