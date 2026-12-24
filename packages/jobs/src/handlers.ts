import type { StandardSchemaV1 } from '@standard-schema/spec'

export type Job = {
  /** Stays the same on every try. Give it to your email or payment provider as the key that keeps a second try from sending twice. */
  id: string
  type: string
  /** 1 for the first try. */
  attempt: number
}

/** Nothing when the job is done. `{ again }` when it has to run again at that time, which does not count as a failure. */
export type JobResult = void | { again: Date }

export type JobHandler<Schema extends StandardSchemaV1 = StandardSchemaV1> = {
  /** Checks the data when a job is added, and again before it runs. Zod, Valibot and others have such schemas. */
  schema: Schema
  /** Throw when it did not work. A job can run twice, for example when the server stops in the middle, so a second run must do no harm. */
  run(data: StandardSchemaV1.InferOutput<Schema>, job: Job): JobResult | Promise<JobResult>
  /** How often it is tried before it is kept as failed. 5 unless you say otherwise. */
  tries?: number
}

/** What to do for each type of job. */
export type JobHandlers<Schemas extends Record<string, StandardSchemaV1> = Record<string, StandardSchemaV1>> = {
  readonly [Type in keyof Schemas]: JobHandler<Schemas[Type]>
}

/** Handlers in a file of their own, with the types of their data. */
export function defineJobs<Schemas extends Record<string, StandardSchemaV1>>(handlers: JobHandlers<Schemas>): JobHandlers<Schemas> {
  return handlers
}

/** Throw it from a handler when another try can't help. The job is kept as failed at once. */
export class TerminalJobError extends Error {
  override readonly name = 'TerminalJobError'
}

export type JobRejectionCode = 'JOB_TYPE_UNKNOWN' | 'JOB_PAYLOAD_INVALID' | 'JOB_TIMED_OUT'

/** No handler has seen the job: nobody knows its type, its data does not fit, or it never came to an end. */
export class JobRejectedError extends Error {
  override readonly name = 'JobRejectedError'
  constructor(readonly code: JobRejectionCode, message: string, options?: ErrorOptions) {
    super(message, options)
  }
}

/** Gets every failed try. `final` says that the job is not tried again. */
export type OnJobError = (error: unknown, job: Job & { final: boolean }) => void | Promise<void>

/** The top fields that a schema refused. What it says about them stays out, because that can quote the data. */
function refusedFields(issues: readonly StandardSchemaV1.Issue[]): string {
  const fields = issues.flatMap(({ path }) => path?.slice(0, 1).map((part) => String(typeof part === 'object' ? part.key : part)) ?? [])
  return fields.length > 0 ? `: ${[...new Set(fields)].join(', ')}` : ''
}

/** The handler of a type, and the data as its schema returns it. */
export async function checkJob(handlers: JobHandlers, type: string, payload: unknown): Promise<{ handler: JobHandler; data: unknown }> {
  const handler = Object.hasOwn(handlers, type) ? handlers[type] : undefined
  if (!handler) throw new JobRejectedError('JOB_TYPE_UNKNOWN', 'there is no handler for this type')
  const checked = await handler.schema['~standard'].validate(payload)
  if (checked.issues) throw new JobRejectedError('JOB_PAYLOAD_INVALID', `the data does not fit${refusedFields(checked.issues)}`, { cause: checked.issues })
  return { handler, data: checked.value }
}

/**
 * Runs a job. A handler can return anything else than `{ again }`, such as the answer of an email provider, and is done then. A time that
 * is no time is a mistake of the handler, and counts as a failed try.
 */
export async function runJob(handler: JobHandler, data: unknown, job: Job): Promise<JobResult> {
  const result: unknown = await handler.run(data, job)
  if (typeof result !== 'object' || result === null || !('again' in result)) return undefined
  const { again } = result
  if (!(again instanceof Date) || Number.isNaN(again.getTime())) throw new TypeError('again has to be a valid Date')
  return { again }
}

/** Data that does not fit will not fit next time. A type that nobody knows can, because a new version may be on its way. */
export function isFinal(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TerminalJobError' || (error as { code?: unknown }).code === 'JOB_PAYLOAD_INVALID')
}

/** What the log and the table may say about an error. Its message can hold personal data. */
export function codeOf(error: unknown): string {
  const { code, name } = (typeof error === 'object' && error !== null ? error : {}) as { code?: unknown; name?: unknown }
  return [code, name].find((each): each is string => typeof each === 'string' && /^[\w.:-]{1,100}$/.test(each)) ?? 'Error'
}

const logError: OnJobError = (error, { type, id, final }) => {
  const why = error instanceof JobRejectedError ? error.message : codeOf(error)
  console.error(`the job ${type} (${id}) failed${final ? ' and is not tried again' : ''}: ${why}`)
}

/** Tells the app about a failed try. What goes wrong there changes nothing about the job. */
export async function report(onError: OnJobError = logError, error: unknown, job: Job & { final: boolean }): Promise<void> {
  try {
    await onError(error, job)
  } catch (thrown) {
    console.error(`onError failed for the job ${job.type} (${job.id}): ${codeOf(thrown)}`)
  }
}
