import { Worker } from 'node:worker_threads'
import { codeFault, failed, LOST, messageOf, sandboxFault, TOO_SLOW } from '../failure.js'
import type { SandboxRunner } from '../index.js'
import { limitPlaces, MAX_PLACES, type Place } from '../places.js'
import { textRunner, type TextHost, type TextResult } from '../text.js'
import { inThisRequest } from './request.js'
import type { FromThread, ToThread } from './thread-messages.js'

export interface ThreadSandboxOptions {
  /** The source of a function that takes `host` and returns what the code gets instead. */
  readonly prelude?: string
  /** The address of the thread's file, for an app whose bundler moves it. The file `quickjs.wasm` has to be beside it. */
  readonly worker?: URL
  /**
   * How many places have a thread at once, 8 without it. Each takes up to 48 MB for its engine and 64 MB for the thread around
   * it. More of them wait, and then get `busy`.
   */
  readonly maxPlaces?: number
}

const TICK_MS = 250
/** A thread that says nothing for two seconds is busy in one long calculation that the engine can't interrupt. */
const SILENT_TICKS = 8
/** Until its first word it only starts, which takes long on a busy server and says nothing about the code. */
const START_TICKS = 40
/** A place that nobody needed for a minute gives its memory back. */
const IDLE_TICKS = 240

interface Run {
  readonly host: TextHost
  readonly finish: (result: TextResult) => void
  /** Questions to the app that are still open. */
  open: number
}

function startThread(file: URL, forget: (gone: Promise<unknown>) => void): Place {
  const worker = new Worker(file, { name: 'sandbox', env: {}, execArgv: [], stdin: false, resourceLimits: { maxOldGenerationSizeMb: 64 } })
  // Only a run keeps the app alive. A thread that waits for the next one doesn't, and neither does the timer.
  worker.unref()
  const runs = new Map<number, Run>()
  const say = (message: ToThread) => worker.postMessage(message)
  let last = 0
  let silent = 0
  let idle = 0
  let hasSpoken = false
  let isOver = false

  /** `blame` says what the code did wrong. Null when the thread ended for any other reason. */
  const stop = (blame: string | null, detail = 'It gave no sign of life.') => {
    if (isOver) return
    isOver = true
    clearInterval(timer)
    forget(worker.terminate())
    // A thread does one thing at a time, so only one run is to blame: the oldest that doesn't wait for the app. When all of
    // them do, one asked and calculated on, and all are of the same place.
    const all = [...runs.values()]
    const culprit = all.find(({ open }) => open === 0) ?? all[0]
    const accident = hasSpoken ? sandboxFault('lost', LOST) : sandboxFault('not-started', `The thread could not start: ${detail}`)
    for (const run of all) {
      run.finish(failed(blame !== null && run === culprit ? codeFault('ended-by-host', blame) : accident, { cold: !hasSpoken }))
    }
    runs.clear()
  }

  // Counted in ticks and not by the clock: when this server itself was busy, that is not the silence of the thread.
  const tick = () => {
    if (runs.size === 0) {
      silent = 0
      idle += 1
      if (idle > IDLE_TICKS) stop(null)
      return
    }
    idle = 0
    silent += 1
    if (silent > (hasSpoken ? SILENT_TICKS : START_TICKS)) stop(hasSpoken ? TOO_SLOW : null)
    else if (silent === 1) say({ type: 'ping' })
  }
  // The types of Workers, which this package loads too, say that this is a number.
  const timer = setInterval(tick, TICK_MS) as unknown as NodeJS.Timeout
  timer.unref()

  worker.on('error', (error) => {
    // Before the first word there was no code in it yet.
    const isFull = hasSpoken && (error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY'
    stop(isFull ? 'It used too much memory and was stopped.' : null, messageOf(error))
  })
  worker.on('exit', () => stop(null, 'It ended at once.'))
  worker.on('message', (message: FromThread) => {
    // It asks for the source before it runs any of it.
    hasSpoken = true
    silent = 0
    if (message.type === 'pong') return
    const run = runs.get(message.run)
    if (!run) return
    if (message.type === 'done') {
      runs.delete(message.run)
      if (runs.size === 0) worker.unref()
      run.finish(message.result)
      return
    }
    run.open += 1
    const reply = (text: string | null) => {
      run.open -= 1
      if (!isOver) say({ type: 'answer', question: message.question, text })
    }
    const given = message.request === null ? run.host.code() : run.host.call(message.request)
    given.then(reply, () => reply(null))
  })

  return {
    run: (job, host) => new Promise((finish) => {
      last += 1
      runs.set(last, { host: inThisRequest(host), finish, open: 0 })
      idle = 0
      worker.ref()
      say({ type: 'run', run: last, job })
    }),
    close: () => stop(null),
  }
}

/**
 * Runs every place in a thread of its own, with an empty environment, that can be ended from outside whatever its code does.
 * Create it once for the whole app: each one that you create has its own threads.
 */
export function threadSandbox({
  prelude,
  worker = new URL('./node-thread.js', import.meta.url),
  maxPlaces = MAX_PLACES,
}: ThreadSandboxOptions = {}): SandboxRunner {
  return textRunner(limitPlaces(maxPlaces, (forget) => {
    try {
      return startThread(worker, forget)
    } catch (error) {
      const failure = failed(sandboxFault('not-started', `The thread could not start: ${messageOf(error)}`), { cold: true })
      const close = () => forget(Promise.resolve())
      // Forgotten at once, so that the next run tries again.
      return { run: async () => { close(); return failure }, close }
    }
  }), prelude)
}
