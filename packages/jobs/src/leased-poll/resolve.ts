import { and, eq, gt, sql } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { jobsTable, markJobCompleted, type JobRow } from '../db-poll.js'
import { requeueNativeJobAfterFailure } from '../db-poll/failure.js'
import { jobLeasesTable, type LeasedJobsSchema } from './schema.js'
import type { JobLease, JobLeaseTarget } from './types.js'
import { safely, integrity, lost } from './errors.js'
import { failedResult, key, leaseView, loadLive, nativeJob, removeLive } from './rows.js'
import * as v from './validate.js'

export async function renewJobLease<S extends LeasedJobsSchema>(tx: PostgresTransaction<S>, value: JobLeaseTarget, leaseSeconds: number): Promise<JobLease> {
  getTransactionIdentity(tx)
  const target = v.target(value), seconds = v.integer(leaseSeconds, 'leaseSeconds', 5, 3600)
  return safely(() => tx.transaction(async scoped => {
    const current = await loadLive(scoped, target)
    const [updated] = await scoped.update(jobLeasesTable).set({
      expiresAt: sql`greatest(${jobLeasesTable.expiresAt}, date_trunc('milliseconds',clock_timestamp()) + ${seconds} * interval '1 second')`,
    }).where(and(key(target), gt(jobLeasesTable.expiresAt, sql`clock_timestamp()`))).returning()
    if (!updated) return lost()
    integrity(updated.jobId === target.jobId && updated.token === target.token && updated.workerId === target.workerId
      && updated.createdAt.getTime() === current.lease.createdAt.getTime() && updated.expiresAt >= current.lease.expiresAt)
    return leaseView(updated)
  }))
}
export async function completeLeasedJob<S extends LeasedJobsSchema>(tx: PostgresTransaction<S>, value: JobLeaseTarget): Promise<void> {
  getTransactionIdentity(tx)
  const target = v.target(value)
  return safely(() => tx.transaction(async scoped => {
    const { job } = await loadLive(scoped, target)
    await markJobCompleted(scoped, job.id)
    const [completed] = await scoped.select().from(jobsTable).where(eq(jobsTable.id, job.id))
    integrity(completed !== undefined && completed.attempts === job.attempts && completed.type === job.type
      && completed.processedAt instanceof Date && Number.isFinite(completed.processedAt.getTime()))
    nativeJob(completed, 'completed')
    await removeLive(scoped, target)
  }))
}
export async function failLeasedJob<S extends LeasedJobsSchema>(
  tx: PostgresTransaction<S>, value: JobLeaseTarget, errorCode: string, retryAt?: Date,
): Promise<JobRow> {
  getTransactionIdentity(tx)
  const target = v.target(value), code = v.code(errorCode)
  const deadline = retryAt === undefined ? undefined : v.timestamp(retryAt, 'retryAt')
  return safely(() => tx.transaction(async scoped => {
    const { job } = await loadLive(scoped, target)
    const result = await requeueNativeJobAfterFailure(scoped, jobsTable, job.id, code, deadline)
    failedResult(job, result, code)
    if (deadline && result.status === 'pending') {
      integrity(result.scheduledFor.getTime() === deadline.getTime())
    }
    await removeLive(scoped, target)
    return result
  }))
}
