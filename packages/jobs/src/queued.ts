import { checkJob, codeOf, isFinal, report, runJob, type Job, type JobHandlers, type JobResult, type OnJobError } from './handlers.js'

/** A job as it travels through a queue. */
export type JobEnvelope<T = unknown> = {
  type: string
  payload: T
}

/**
 * Remembers the jobs that have run. Keep a key for as long as the same job can come back. We give no `ttl`.
 */
export interface IdempotencyStore {
  seen(key: string): Promise<boolean>
  mark(key: string, ttl?: number): Promise<void>
}

export type QueuedJobsOptions = {
  /** Gets every failed try. Without it, the type, the ID and the code of the error go to the log. */
  onError?: OnJobError
  /**
   * Skips a job that has run already, which is when `store` has its `key`. The key is made from the data as the schema returns it and has
   * to be different for each job. Without an answer, a job is never skipped.
   */
  idempotency?: { key(job: JobEnvelope, id: string): string | undefined; store: IdempotencyStore }
}

/** Runs one job of a queue. The answer says what the queue should do with it. */
export async function runQueued(
  handlers: JobHandlers, payload: unknown, job: Job, { onError, idempotency }: QueuedJobsOptions = {},
): Promise<{ next: 'done' | 'again' | 'failed' | 'over'; result: JobResult; error?: unknown }> {
  try {
    const { handler, data } = await checkJob(handlers, job.type, payload)
    // Awaited, because plain JavaScript can pass an async function, and its promise would be the same key for every job.
    const key = await idempotency?.key({ type: job.type, payload: data }, job.id)
    if (idempotency && key && (await idempotency.store.seen(key))) {
      console.info(`skipped the job ${job.type} (${job.id}): it has already run`)
      return { next: 'done', result: undefined }
    }
    const result = await runJob(handler, data, job)
    if (result) return { next: 'again', result }
    if (idempotency && key) await idempotency.store.mark(key)
    return { next: 'done', result: undefined }
  } catch (error) {
    // A queue keeps nothing itself, so only a handler that says so ends a job here.
    const final = isFinal(error) && codeOf(error) !== 'JOB_PAYLOAD_INVALID'
    await report(onError, error, { ...job, final })
    return { next: final ? 'over' : 'failed', result: undefined, error }
  }
}
