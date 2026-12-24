import { failed, LOST, messageOf, sandboxFault } from './failure.js'
import type { SandboxCallError, SandboxFailure, SandboxHost, SandboxJob, SandboxLimits, SandboxRan, SandboxRunner } from './index.js'

/*
 * Between the app and an engine there is only text, whether the engine is in the same process, in a thread or in a Durable
 * Object. This file is the side of the app.
 */

const MB = 1024 * 1024
/** Characters in the source, the input, one request to the app, its answer, and the answer of a function. */
export const MAX_TEXT = 2 * MB
/** What all runs of a place reserve together, so no run can have more. A run needs the smaller number to open its world at all. */
export const ROOM_BYTES = 32 * MB
/** How long a run waits for room before it gets `busy`. */
export const WAIT_MS = 2_000
const MIN_MEMORY_BYTES = MB
const MAX_TIME_MS = 60 * 60 * 1_000

export interface TextJob {
  readonly place: string
  readonly digest: string
  readonly limits: SandboxLimits
  /** JSON with `name` and `input`. */
  readonly task: string
  readonly prelude?: string
}

export interface TextHost {
  readonly code: () => Promise<string>
  /** JSON to JSON: `{ method, args }` to `{ value }` or `{ error: { code, message } }`. Rejects only when nobody waits for the run any more. */
  readonly call: (request: string) => Promise<string>
}

/** `json` is an object with `value`. */
export type TextResult = SandboxRan & ({ readonly ok: true; readonly json: string } | SandboxFailure)

export type RunText = (job: TextJob, host: TextHost) => Promise<TextResult>

const refusal = (code: string, message: string) => JSON.stringify({ error: { code, message } })
export const UNAVAILABLE = refusal('unavailable', 'The app could not do this.')

/** By its tag, because an app can have two copies of this package. */
const isCallError = (error: unknown): error is SandboxCallError =>
  error instanceof Error && '_tag' in error && error._tag === 'SandboxCallError' && 'code' in error && typeof error.code === 'string'

async function answer(host: SandboxHost, request: string): Promise<string> {
  let given: string
  try {
    const { method, args } = JSON.parse(request) as { method?: unknown; args?: unknown }
    if (typeof method !== 'string' || !Array.isArray(args)) return UNAVAILABLE
    given = JSON.stringify({ value: await host.call(method, args) })
  } catch (error) {
    if (!isCallError(error)) return UNAVAILABLE
    given = refusal(error.code, error.message)
  }
  return given.length > MAX_TEXT ? refusal('too-much-text', 'The answer is longer than 2 MB.') : given
}

const inRange = (what: string, value: unknown, least: number, most: number): number => {
  if (typeof value === 'number' && value >= least && value <= most) return value
  throw new RangeError(`${what} has to be a number from ${least} to ${most}`)
}

const named = (what: string, value: unknown): string => {
  if (typeof value === 'string' && value !== '') return value
  throw new TypeError(`${what} has to be a text that is not empty`)
}

/** Throws when the app asks for something that can't be run. */
function toTextJob({ place, digest, name, input, limits }: SandboxJob, prelude: string | undefined): TextJob {
  if (typeof name !== 'string') throw new TypeError('name has to be a text')
  const task = JSON.stringify({ name, input })
  if (task.length > MAX_TEXT) throw new RangeError('input is longer than 2 MB')
  return {
    place: named('place', place),
    digest: named('digest', digest),
    limits: {
      steps: inRange('limits.steps', limits.steps, 1, Number.MAX_SAFE_INTEGER),
      memoryBytes: inRange('limits.memoryBytes', limits.memoryBytes, MIN_MEMORY_BYTES, ROOM_BYTES),
      calls: inRange('limits.calls', limits.calls, 0, Number.MAX_SAFE_INTEGER),
      timeMs: inRange('limits.timeMs', limits.timeMs, 1, MAX_TIME_MS),
    },
    task,
    prelude,
  }
}

async function sourceOf(host: SandboxHost): Promise<string> {
  const code = await host.code()
  if (typeof code !== 'string') throw new TypeError('The source has to be a text.')
  // One character too many is enough for the engine to refuse it, so no more of it has to travel.
  return code.slice(0, MAX_TEXT + 1)
}

/** Makes the runner for the app out of one that knows only text. */
export function textRunner(run: RunText, prelude?: string): SandboxRunner {
  return {
    async run(job, host) {
      let textJob: TextJob
      try {
        textJob = toTextJob(job, prelude)
      } catch (error) {
        return failed(sandboxFault('not-started', `This job can't be run: ${messageOf(error)}`))
      }
      try {
        const result = await run(textJob, { code: () => sourceOf(host), call: (request) => answer(host, request) })
        const { log, cold } = result
        if (!result.ok) return failed(result, { log, cold })
        return { ok: true, value: (JSON.parse(result.json) as { value?: unknown }).value ?? null, log, cold }
      } catch {
        return failed(sandboxFault('lost', LOST))
      }
    },
  }
}
