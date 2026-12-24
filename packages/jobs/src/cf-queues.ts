import type { JobHandlers } from './handlers.js'
import { runQueued, type QueuedJobsOptions } from './queued.js'

export { defineJobs, JobRejectedError, TerminalJobError } from './handlers.js'
export type { Job, JobHandler, JobHandlers, JobResult, OnJobError } from './handlers.js'
export type { IdempotencyStore, JobEnvelope, QueuedJobsOptions } from './queued.js'

/** A message of Cloudflare Queues, with what this needs of it. */
export type QueueMessage<T = unknown> = {
  readonly id: string
  readonly body: T
  readonly attempts: number
  ack(): void
  retry(options?: { delaySeconds?: number }): void
}

export type QueueBatch<T = unknown> = { readonly messages: readonly QueueMessage<T>[] }

/** The longest delay that Cloudflare Queues takes. */
const LONGEST_DELAY_SECONDS = 12 * 60 * 60

/**
 * Runs the messages `{ type, payload }` of a batch. One that worked is done. One that failed goes back to the queue, also when nobody
 * knows its type or its data does not fit. At the limit of the queue it lands in the dead-letter queue, so give yours one.
 */
export async function consume(handlers: JobHandlers, batch: QueueBatch, options?: QueuedJobsOptions): Promise<void> {
  for (const message of batch.messages) {
    // The queue may have sent anything.
    const { type, payload } = (typeof message.body === 'object' && message.body !== null ? message.body : {}) as { type?: unknown; payload?: unknown }
    const { next, result } = await runQueued(handlers, payload, { id: message.id, type: String(type), attempt: message.attempts }, options)
    if (next === 'failed') message.retry()
    else if (result) {
      const seconds = Math.ceil((result.again.getTime() - Date.now()) / 1000)
      message.retry({ delaySeconds: Math.min(Math.max(seconds, 0), LONGEST_DELAY_SECONDS) })
    } else message.ack()
  }
}
