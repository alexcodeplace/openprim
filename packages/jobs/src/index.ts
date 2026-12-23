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

/** Injected idempotency strategy — typical impls use KV, table, unique-index, processedAt, status-claim. */
export interface IdempotencyStore {
  seen(key: string): Promise<boolean>
  mark(key: string, ttl?: number): Promise<void>
}

export type DispatchOpts<E> = {
  /**
   * Throws for a job whose type nobody registered and for a payload that its schema refuses, so that the queue keeps the job.
   * Without it such a job is over: it is logged, and `onTerminalFailure` gets it.
   */
  strict?: boolean
  /**
   * Skips a job that has already run. A job has run when `store` has its `key`, so the key has to be different for each job:
   * give a function of the job. It is asked only for a payload that its schema accepts, and an empty answer means that this
   * job is never skipped. A text is the key of the one job in this call. `consume` adds the ID of the message to it.
   */
  idempotency?: { key: string | ((job: JobEnvelope) => string | undefined); store: IdempotencyStore }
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
      const reject = async (code: JobRejectionCode, detail: string, issues?: unknown): Promise<void> => {
        // First of all the log: a queue can give the job up in the end, and then this is the only trace of it.
        console.warn(detail, ...(issues ? [issues] : []))
        // Not a TerminalJobError: whoever is strict wants to have the job back.
        if (opts?.strict) throw new Error(detail, { cause: issues })
        await opts?.onTerminalFailure?.(new TerminalJobError(detail, { code, cause: issues }), env, msg)
      }

      const entry = handlers.get(msg.type)
      if (!entry) return reject('JOB_TYPE_UNKNOWN', `unknown job type: ${msg.type}`)

      const validated = await entry.schema['~standard'].validate(msg.payload)
      if (validated.issues) return reject('JOB_PAYLOAD_INVALID', `malformed job payload for type ${msg.type}`, validated.issues)

      const store = opts?.idempotency?.store
      const key = typeof opts?.idempotency?.key === 'function' ? opts.idempotency.key(msg) : opts?.idempotency?.key
      if (store && key && (await store.seen(key))) return

      try {
        await entry.handle(env, validated.value, msg)
        if (store && key) await store.mark(key)
      } catch (err) {
        if (err instanceof TerminalJobError) {
          await opts?.onTerminalFailure?.(err, env, msg)
          return
        }
        throw err
      }
    },
  }
}
