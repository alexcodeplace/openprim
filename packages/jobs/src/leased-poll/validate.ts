import type { ClaimJobLeasesInput, JobLeaseTarget, RecoverJobLeasesInput, RetryFailedJobInput } from './types.js'
import { invalid } from './errors.js'

function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field)
}
export function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid(field)
  return value
}
function worker(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value)) invalid('workerId')
  return value
}
export function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) invalid(field)
  return value.toLowerCase()
}
export function timestamp(value: unknown, field: string): Date {
  if (!(value instanceof Date)) invalid(field)
  const copy = new Date(value)
  if (!Number.isFinite(copy.getTime()) || copy.getUTCFullYear() < 1 || copy.getUTCFullYear() > 9999) invalid(field)
  return copy
}
export function claimInput(value: ClaimJobLeasesInput): ClaimJobLeasesInput {
  object(value, 'input')
  return { workerId: worker(value.workerId), limit: integer(value.limit, 'limit', 1, 100), leaseSeconds: integer(value.leaseSeconds, 'leaseSeconds', 5, 3600) }
}
export function target(value: JobLeaseTarget): JobLeaseTarget {
  object(value, 'target')
  return { jobId: uuid(value.jobId, 'jobId'), token: uuid(value.token, 'token'), workerId: worker(value.workerId) }
}
export function recovery(value: RecoverJobLeasesInput): RecoverJobLeasesInput {
  object(value, 'input')
  return { limit: integer(value.limit, 'limit', 1, 100) }
}
export function code(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Z0-9_:-]{1,100}$/.test(value)) invalid('errorCode')
  return value
}

export function retryInput(value: RetryFailedJobInput): RetryFailedJobInput {
  object(value, 'input')
  return { jobId: uuid(value.jobId, 'jobId'), expectedAttempts: integer(value.expectedAttempts, 'expectedAttempts', 1, 32) }
}
