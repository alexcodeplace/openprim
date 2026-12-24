import { codeFault, failed, LOST, sandboxFault } from '../failure.js'
import type { SandboxRunner } from '../index.js'
import { textRunner, type TextHost, type TextJob, type TextResult } from '../text.js'
import { inThisRequest } from './request.js'

/** The binding of `SandboxObject`, such as `env.SANDBOX`. */
export interface SandboxNamespace<Id = unknown> {
  idFromName(name: string): Id
  get(id: Id): { run(job: TextJob, host: TextHost): Promise<TextResult> }
}

export interface ObjectSandboxOptions {
  /** The source of a function that takes `host` and returns what the code gets instead. */
  readonly prelude?: string
}

/** The object ends a run in time by itself. After this much more nobody waits for it. */
const SILENT_MS = 4_000

async function runInObject<Id>(namespace: SandboxNamespace<Id>, job: TextJob, host: TextHost): Promise<TextResult> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let giveUp: (result: TextResult) => void = () => {}
  let isOver = false
  // Silence says nothing about this code: objects can share a thread, so the code of another place may be what is busy. Only
  // Cloudflare knows, and says so with an error when the object has used up its CPU time.
  const silence = new Promise<TextResult>((resolve) => {
    giveUp = resolve
  })
  const wait = () => {
    clearTimeout(timer)
    if (!isOver) timer = setTimeout(() => giveUp(failed(sandboxFault('lost', LOST))), job.limits.timeMs + SILENT_MS)
  }
  /** The app has its answer by now, and may have tried again. The object can still be at work, and must not reach it any more. */
  const checkOpen = () => {
    if (isOver) throw new Error('Nobody waits for this run any more.')
  }
  /** The time of the code starts when the app has handed over the source. */
  const code = async (): Promise<string> => {
    checkOpen()
    wait()
    const source = await host.code()
    wait()
    return source
  }
  const call = async (request: string): Promise<string> => {
    checkOpen()
    return host.call(request)
  }
  wait()
  try {
    let object: ReturnType<SandboxNamespace<Id>['get']>
    try {
      object = namespace.get(namespace.idFromName(job.place))
    } catch {
      return failed(sandboxFault('not-started', 'There is no Durable Object for the sandbox. Look at its binding.'))
    }
    // Functions of their own, because only those can be called from the other side.
    return await Promise.race([object.run(job, inThisRequest({ code, call })), silence])
  } catch (error) {
    // Cloudflare ends an object that calculates for too long where the engine can't interrupt it. Anything else is a new
    // version of the app, a restart or a limit of the account.
    const isBusy = error instanceof Error && /\bCPU\b/.test(error.message)
    return failed(isBusy ? codeFault('ended-by-host', 'It calculated for too long and was stopped.') : sandboxFault('lost', LOST))
  } finally {
    isOver = true
    clearTimeout(timer)
  }
}

/**
 * Runs every place in a Durable Object of its own, away from the requests of the app. Cloudflare can put several objects into one
 * isolate, where they share a thread and 128 MB.
 */
export function objectSandbox<Id>(namespace: SandboxNamespace<Id>, { prelude }: ObjectSandboxOptions = {}): SandboxRunner {
  return textRunner((job, host) => runInObject(namespace, job, host), prelude)
}
