import type { StandardSchemaV1 } from '@standard-schema/spec'

/** Type-discriminated job envelope — dispatch keys on `type`. */
export type JobEnvelope<T = unknown> = {
  type: string
  payload: T
}

/**
 * Structurally matches `@cloudflare/workers-types` `Message` — declared locally so
 * core needs no CF types at the `.` entry.
 */
export type QueueMessage<T = unknown> = {
  readonly id: string
  readonly timestamp: Date
  readonly body: T
  readonly attempts: number
  ack(): void
  retry(options?: { delaySeconds?: number }): void
}

/**
 * Structurally matches `@cloudflare/workers-types` `MessageBatch` — declared locally.
 */
export type QueueBatch<T = unknown> = {
  readonly queue: string
  readonly messages: readonly QueueMessage<T>[]
  retryAll(options?: { delaySeconds?: number }): void
  ackAll(): void
}

/** Why the registry gave a job up by itself. An error from your own handler has no code. */
export type JobRejectionCode = 'JOB_TYPE_UNKNOWN' | 'JOB_PAYLOAD_INVALID'

/** Marker for domain-terminal failures — ack after writing FAILED state, never retry. */
export class TerminalJobError extends Error {
  override readonly name = 'TerminalJobError'
  readonly code?: JobRejectionCode
  constructor(message?: string, options?: ErrorOptions & { code?: JobRejectionCode }) {
    super(message, options)
    if (options?.code) this.code = options.code
  }
}

/**
 * Injected idempotency strategy — typical impls use KV, table, unique-index, processedAt, status-claim. Keep a key for as long as
 * the same job can come back. The registry gives no `ttl`.
 */
export interface IdempotencyStore {
  seen(key: string): Promise<boolean>
  mark(key: string, ttl?: number): Promise<void>
}

/**
 * Makes the key of a job. `job.payload` is what the schema made of it, and `id` is the ID of the message or the row, where there is
 * one. An empty answer means that this job is never skipped.
 */
export type JobKey<Id extends string | undefined = undefined> = (job: JobEnvelope, id: Id) => string | undefined

export type DispatchOpts<E> = {
  /**
   * Throws for a job whose type nobody registered and for a payload that its schema refuses, so that the queue keeps the job.
   * Without it such a job is over: it is logged, and `onTerminalFailure` gets it.
   */
  strict?: boolean
  /** Names the job in the log, next to its type. `consume` and `dispatchOutboxRow` give the ID of the message or the row. */
  id?: string
  /**
   * Skips a job that has already run, which is when `store` has its `key`. A text is the key of the one job in this call. Each
   * skip is logged.
   */
  idempotency?: { key: string | JobKey; store: IdempotencyStore }
  /**
   * Fired before a job that will not be tried again is acknowledged — write FAILED state here. `err.code` is
   * `JOB_TYPE_UNKNOWN` or `JOB_PAYLOAD_INVALID` when no handler has seen the job, and then nobody has checked `msg.payload`.
   * An error thrown in here makes the queue try the job again.
   */
  onTerminalFailure?: (
    err: TerminalJobError,
    env: E,
    msg: JobEnvelope,
  ) => void | Promise<void>
}

/** The options where one call runs many jobs. The key is a function, because a text would be the same for all of them. */
export type ManyJobsOpts<E, Id extends string | undefined = undefined> = Omit<DispatchOpts<E>, 'idempotency' | 'id'> & {
  idempotency?: { key: JobKey<Id>; store: IdempotencyStore }
}

type HandlerEntry<E> = {
  schema: StandardSchemaV1
  handle: (env: E, payload: unknown, msg: JobEnvelope) => Promise<void>
}

export type JobRegistry<E> = {
  register<T>(
    type: string,
    schema: StandardSchemaV1<unknown, T>,
    handle: (env: E, payload: T, msg: JobEnvelope<T>) => Promise<void>,
  ): void
  dispatch(env: E, msg: JobEnvelope, opts?: DispatchOpts<E>): Promise<void>
}

/** The top fields that a schema refused. What it says about them stays out of the log, because that can quote the payload. */
function refusedFields(issues: readonly StandardSchemaV1.Issue[] = []): string {
  const fields = issues.flatMap(({ path }) => path?.slice(0, 1).map((part) => String(typeof part === 'object' ? part.key : part)) ?? [])
  return fields.length > 0 ? `: ${[...new Set(fields)].join(', ')}` : ''
}

export function createJobRegistry<E>(): JobRegistry<E> {
  const handlers = new Map<string, HandlerEntry<E>>()

  return {
    register(type, schema, handle) {
      handlers.set(type, {
        schema,
        handle: handle as HandlerEntry<E>['handle'],
      })
    },

    async dispatch(env, msg, opts) {
      // The log names a job by its type and ID. The payload, the key and the message of an error can hold personal data.
      const id = opts?.id ? ` (${opts.id})` : ''
      const reject = async (code: JobRejectionCode, detail: string, issues?: readonly StandardSchemaV1.Issue[]): Promise<void> => {
        // First of all the log: a queue can give the job up in the end, and then this is the only trace of it.
        console.warn(`${detail}${id}${refusedFields(issues)}`)
        // Not a TerminalJobError: whoever is strict wants to have the job back.
        if (opts?.strict) throw new Error(detail, { cause: issues })
        await opts?.onTerminalFailure?.(new TerminalJobError(detail, { code, cause: issues }), env, msg)
      }

      const entry = handlers.get(msg.type)
      if (!entry) return reject('JOB_TYPE_UNKNOWN', `unknown job type: ${msg.type}`)

      const validated = await entry.schema['~standard'].validate(msg.payload)
      if (validated.issues) return reject('JOB_PAYLOAD_INVALID', `malformed job payload for type ${msg.type}`, validated.issues)

      const store = opts?.idempotency?.store
      const given = opts?.idempotency?.key
      // Awaited, because plain JavaScript can pass an async function, and its promise would be the same key for every job.
      const key = typeof given === 'function' ? await given({ type: msg.type, payload: validated.value }, undefined) : given
      if (store && key && (await store.seen(key))) {
        console.info(`skipped a job of type ${msg.type}${id}: it has already run`)
        return
      }

      try {
        await entry.handle(env, validated.value, msg)
        if (store && key) await store.mark(key)
      } catch (err) {
        if (err instanceof TerminalJobError) {
          console.warn(`a job of type ${msg.type}${id} failed and is not tried again`)
          await opts?.onTerminalFailure?.(err, env, msg)
          return
        }
        throw err
      }
    },
  }
}
