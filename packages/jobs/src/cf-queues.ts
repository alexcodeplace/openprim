import type { JobEnvelope, JobRegistry, ManyJobsOpts } from './index.js'
import { optsById } from './job-key.js'
import type { QueueBatch } from './index.js'

/** CF `Queue` binding — structural subset used by this adapter. */
export type QueueBinding<T = unknown> = {
  send(message: T, options?: { contentType?: string; delaySeconds?: number }): Promise<void>
}

/** Name → binding map for many named queues. */
export type QueueBindings = Record<string, QueueBinding>

export async function enqueue<T>(queue: QueueBinding<T>, body: T): Promise<void> {
  await queue.send(body)
}

export function resolveQueue(bindings: QueueBindings, name: string): QueueBinding {
  const queue = bindings[name]
  if (!queue) throw new Error(`queue binding not found: ${name}`)
  return queue
}

/**
 * Runs every message of the batch and acknowledges it, or asks the queue to send it again when its handler throws. The key of
 * `idempotency` gets the job and the ID of the message.
 */
export async function consume<E>(
  registry: JobRegistry<E>,
  batch: QueueBatch<JobEnvelope>,
  env: E,
  opts?: ManyJobsOpts<E, string>,
): Promise<void> {
  const optsFor = optsById(opts, 'consume')
  for (const msg of batch.messages) {
    try {
      await registry.dispatch(env, msg.body, optsFor(msg.id))
      msg.ack()
    } catch (err) {
      // Not the message of the error, which can quote the payload. The queue may have sent anything, so the body can be empty.
      console.error(`a job of type ${msg.body?.type} (${msg.id}) failed and goes back to the queue: ${err instanceof Error ? err.name : typeof err}`)
      msg.retry()
    }
  }
}
