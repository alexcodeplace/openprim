import type { DispatchOpts, ManyJobsOpts } from './index.js'

/**
 * The options for each job by its ID. The types allow only a function as the key, and plain JavaScript can still pass a text. That
 * would be the same key for all jobs, and only the first would run, so the ID is added to it.
 */
export function optsById<E>(opts: ManyJobsOpts<E, string> | undefined, caller: string): (id: string) => DispatchOpts<E> {
  const { idempotency, ...rest }: ManyJobsOpts<E, string> = opts ?? {}
  if (!idempotency) return (id) => ({ ...rest, id })
  const { store } = idempotency
  const key: unknown = idempotency.key
  if (typeof key === 'function') return (id) => ({ ...rest, id, idempotency: { key: (job) => idempotency.key(job, id), store } })
  if (typeof key !== 'string') return (id) => ({ ...rest, id })
  console.warn(`${caller} adds the ID to an idempotency key that is a text, so the same job with another ID runs again. Pass a function of the job.`)
  return (id) => ({ ...rest, id, idempotency: { key: `${key}:${id}`, store } })
}
