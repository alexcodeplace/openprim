import { failed } from './failure.js'

/** What one run may use. */
export interface SandboxLimits {
  /** How much it may calculate. One step is about ten thousand loops or function calls. */
  readonly steps: number
  /**
   * Room that is reserved for the run, and the largest single piece it can ask for, from 1 to 32 MB. It is NOT the most it can
   * use, because the engine doesn't count that. The hard limit is 48 MB for all runs of a place.
   */
  readonly memoryBytes: number
  /** How often it may ask the app for something. */
  readonly calls: number
  /** Milliseconds, waiting for the app included. At most an hour. On Cloudflare it covers only waiting: the clock there stands still while code calculates. */
  readonly timeMs: number
}

export interface SandboxJob {
  /** Who the code belongs to. Two places never share an engine. With several tenants, the tenant is a part of it. */
  readonly place: string
  /** Names the code, so that it is fetched once. Other code needs another digest. */
  readonly digest: string
  /** The function to call. An empty name gives the names of all functions instead, see `listFunctions`. */
  readonly name: string
  /** Any JSON value, the first argument of the function. */
  readonly input: unknown
  readonly limits: SandboxLimits
}

/** What the code can reach. It runs outside the sandbox. */
export interface SandboxHost {
  /** The source, one JavaScript module without imports. Asked only when the engine doesn't have it. */
  code(): Promise<string>
  /**
   * Answers one request with a JSON value. MUST check the rights each time: the request comes from the code, and so does
   * everything in it.
   */
  call(method: string, args: readonly unknown[]): Promise<unknown>
}

export type CodeFaultReason =
  | 'threw'
  | 'no-function'
  | 'bad-answer'
  | 'too-many-steps'
  | 'too-slow'
  | 'too-many-calls'
  | 'too-much-memory'
  | 'too-much-text'
  | 'never-settles'
  | 'ended-by-host'

export type SandboxFaultReason = 'busy' | 'lost' | 'not-started'

export type SandboxFailure =
  /** The code did it. */
  | { readonly ok: false; readonly fault: 'code'; readonly reason: CodeFaultReason; readonly message: string }
  /** Not the code. The message is for your own log, because it can name files of your server. */
  | { readonly ok: false; readonly fault: 'sandbox'; readonly reason: SandboxFaultReason; readonly message: string }

export interface SandboxRan {
  /** What the code wrote with `host.log`: at most 50 lines of 500 characters. */
  readonly log: readonly string[]
  /** The engine had to start or to fetch the code first, so a slow answer says nothing about the code. */
  readonly cold: boolean
}

export type SandboxResult<Value = unknown> = SandboxRan & ({ readonly ok: true; readonly value: Value } | SandboxFailure)

export interface SandboxRunner {
  /** Never throws. */
  run(job: SandboxJob, host: SandboxHost): Promise<SandboxResult>
}

/** Throw it in `host.call` to tell the code what is wrong. Any other error reaches the code as `unavailable`, without its text. */
export class SandboxCallError extends Error {
  readonly _tag = 'SandboxCallError' as const
  override readonly name = 'SandboxCallError'
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

const LOADING: SandboxLimits = { steps: 100, memoryBytes: 8 * 1024 * 1024, calls: 20, timeMs: 8_000 }

/**
 * Loads the code and gives the names of the functions that it exports, without calling one. Use another place than the running
 * version has, or bad code could end that one too.
 */
export async function listFunctions(
  runner: SandboxRunner,
  { place, digest, code }: { readonly place: string; readonly digest: string; readonly code: string },
): Promise<SandboxResult<readonly string[]>> {
  const result = await runner.run({ place, digest, name: '', input: null, limits: LOADING }, {
    code: async () => code,
    call: async () => {
      throw new SandboxCallError('only-loading', 'The code is only loaded now.')
    },
  })
  if (!result.ok) return result
  // The names come from inside, where the code can have changed everything.
  const { value, log, cold } = result
  if (!Array.isArray(value) || !value.every((name): name is string => typeof name === 'string')) {
    return failed({ ok: false, fault: 'code', reason: 'bad-answer', message: 'It gave no list of names.' }, { log, cold })
  }
  return { ok: true, value, log, cold }
}
