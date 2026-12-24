import variant from '@jitl/quickjs-wasmfile-release-sync'
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core'
import { codeFault, LOST, messageOf, sandboxFault, TOO_SLOW } from './failure.js'
import type { CodeFaultReason, SandboxFailure } from './index.js'
import { CODE_FILE, INSIDE, MAX_LOG } from './inside.js'
import { MAX_TEXT, ROOM_BYTES, UNAVAILABLE, WAIT_MS, type RunText, type TextHost, type TextJob } from './text.js'

/*
 * QuickJS, a small JavaScript engine compiled to WebAssembly. The code sees nothing but this engine and two functions that hand
 * text to the app.
 */

const MB = 1024 * 1024
const PAGE = 64 * 1024
/**
 * The engine needs 5 MB for itself and asks for 16 at the start. A Worker has 128 MB for everything in it. The reserve is for
 * stopping code that took all the rest. The engine never asks for less than a twentieth of what it has.
 */
const MEMORY_BYTES = { initial: 16 * MB, most: 48 * MB, reserve: 3 * MB }
/** The app has to hand over the source within this, and the engine has to start. A run that waited for ever would keep its room. */
const START_MS = 10_000
/** The memory of an engine only ever grows, so a large one is thrown away once nobody uses it. */
const LARGE_BYTES = 32 * MB
/** The engine itself has 5 MB of stack. Code that calls itself too deeply gets an error long before that. */
const STACK_BYTES = 256 * 1024
const JOBS_AT_ONCE = 100
/** Code that was stopped this often and still goes on is ended together with its engine. */
const MOST_STOPS = 20
const KEPT_CODES = 3

/**
 * What this build of the engine calls the things that are replaced below. The names belong to version 0.32.0, so the peers are
 * pinned to it.
 */
const CLOCK = 'p'
const LOCAL_TIME = 'm'
const INTERRUPT = 'i'
const MALLOC = 'v'
const WRONG_VERSION = 'The sandbox needs version 0.32.0 of quickjs-emscripten-core and @jitl/quickjs-wasmfile-release-sync.'

interface MachineState {
  /** What the engine takes for the current time. */
  time: number
  runs: number
  /** Something went wrong in the engine itself. Nothing in it may be touched again. */
  isBroken: boolean
  /** It broke because the runs that wait in it left no memory for another one. */
  isFull: boolean
  /** Memory ran out in it once. It is thrown away as soon as nobody uses it. */
  isRetired: boolean
  /** The run that has the turn asked for more memory last time and got none. */
  isExhausted: boolean
  /** How often the run that has the turn was told to stop. */
  stops: number
}

interface Machine extends MachineState {
  readonly quickjs: QuickJSWASMModule
  readonly memory: WebAssembly.Memory
  /** Wakes every run that waits for the app. */
  readonly sleepers: Set<() => void>
}

/** Why a run is over. */
class RunEnded extends Error {
  constructor(readonly failure: SandboxFailure) {
    super(failure.message)
  }
}

const byCode = (reason: CodeFaultReason, message: string) => new RunEnded(codeFault(reason, message))
const lost = () => new RunEnded(sandboxFault('lost', LOST))
const notStarted = (message: string) => new RunEnded(sandboxFault('not-started', message))

function tooMuchMemory(machine: MachineState): RunEnded {
  machine.isRetired = true
  return byCode('too-much-memory', 'It used too much memory and was stopped.')
}

const isTrap = (error: unknown) => error instanceof WebAssembly.RuntimeError || error instanceof RangeError

/** Used on as long as something runs in it: a second engine beside it could take more memory than a Worker has. */
const isUsable = (machine: Machine | null): machine is Machine =>
  machine !== null && !machine.isBroken && (machine.runs > 0 || (!machine.isRetired && machine.memory.buffer.byteLength < LARGE_BYTES))

async function inTime<T>(work: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('It took too long.')), START_MS)
  })
  try {
    return await Promise.race([work(), late])
  } finally {
    clearTimeout(timer)
  }
}

function breakMachine(machine: Machine): void {
  machine.isBroken = true
  for (const wake of machine.sleepers) wake()
}

async function newMachine(module: WebAssembly.Module): Promise<Machine> {
  const { initial, most, reserve } = MEMORY_BYTES
  const memory = new WebAssembly.Memory({ initial: initial / PAGE, maximum: (most + reserve) / PAGE })
  const state: MachineState = { time: 0, runs: 0, isBroken: false, isFull: false, isRetired: false, isExhausted: false, stops: 0 }

  const instantiateWasm = (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void): WebAssembly.Exports => {
    const given = imports.a
    const interrupt = given?.[INTERRUPT]
    if (typeof given?.[CLOCK] !== 'function' || typeof given?.[LOCAL_TIME] !== 'function' || typeof interrupt !== 'function') throw new Error(WRONG_VERSION)
    const { exports } = new WebAssembly.Instance(module, {
      a: {
        ...given,
        // The clock of the server stays outside, and so does its time zone: zeros are UTC.
        [CLOCK]: () => state.time,
        [LOCAL_TIME]: (_time: bigint, parts: number) => {
          new Int32Array(memory.buffer, parts, 10).fill(0)
        },
        // The library catches every error of its interrupt handler, so only an error from here gets through the engine.
        [INTERRUPT]: (...args: unknown[]): unknown => {
          const answer: unknown = interrupt(...args)
          if (state.stops > MOST_STOPS) throw new WebAssembly.RuntimeError('The code does not stop.')
          return answer
        },
      },
    })
    const malloc = exports[MALLOC]
    if (typeof malloc !== 'function') throw new Error(WRONG_VERSION)
    // The library doesn't look whether it got memory. Without any it would write a long text over the engine itself.
    const checkedMalloc = (bytes: number): number => {
      const address = malloc(bytes) as number
      if (address === 0 && bytes > 0) throw tooMuchMemory(state)
      return address
    }
    done({ exports: { ...exports, [MALLOC]: checkedMalloc } })
    return exports
  }

  const quickjs = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory: memory, emscriptenModule: { instantiateWasm } }))
  const grow = memory.grow.bind(memory)
  // The engine asks up to three times, for less each time, so the last answer counts.
  memory.grow = (pages) => {
    state.isExhausted = true
    if (memory.buffer.byteLength + pages * PAGE > most + (state.isRetired ? reserve : 0)) throw new Error('The engine has no memory left.')
    const before = grow(pages)
    state.isExhausted = false
    return before
  }
  // The same object, not a copy, because the functions above go on using it.
  return Object.assign(state, { quickjs, memory, sleepers: new Set<() => void>() })
}

/** Text from inside. Its length is asked first, so that a huge one never leaves the sandbox. */
function readText(context: QuickJSContext, handle: QuickJSHandle, most = MAX_TEXT): string {
  if (context.typeof(handle) !== 'string') throw byCode('bad-answer', 'It gave something that is no text.')
  const length = context.getProp(handle, 'length')
  const size = context.getNumber(length)
  length.dispose()
  if (size > most) throw byCode('too-much-text', `It gave more than ${most} characters of text at once.`)
  return context.getString(handle)
}

function describe(context: QuickJSContext, error: QuickJSHandle): string {
  const parts = ['name', 'message'].map((key) => {
    const part = context.getProp(error, key)
    try {
      return context.typeof(part) === 'string' ? readText(context, part) : ''
    } finally {
      part.dispose()
    }
  })
  return parts.filter(Boolean).join(': ')
}

const REASONS_FROM_INSIDE: readonly CodeFaultReason[] = ['threw', 'no-function', 'bad-answer']

/** What the inside says about a failed call, or null when it worked. The code can have changed everything there, so it can be anything. */
function failureIn(text: string): { readonly reason: CodeFaultReason; readonly message: string } | null {
  let answer: unknown
  try {
    answer = JSON.parse(text)
  } catch {
    answer = null
  }
  if (typeof answer !== 'object' || answer === null) return { reason: 'bad-answer', message: 'It gave an answer that nobody can read.' }
  const { reason, message } = answer as { reason?: unknown; message?: unknown }
  if (reason === undefined) return null
  return { reason: REASONS_FROM_INSIDE.find((known) => known === reason) ?? 'threw', message: typeof message === 'string' ? message : '' }
}

/** `Math.random` starts from the time when a world opens. This one makes it different in each, and says nothing about the clock. */
function randomTime(): number {
  const [high = 0, low = 0] = crypto.getRandomValues(new Uint32Array(2))
  return (high % 2 ** 18) * 2 ** 32 + low
}

/**
 * An empty world for one run. It has the language itself and nothing else.
 *
 * `memoryBytes` refuses only a single piece of that size: this build of QuickJS counts 8 bytes for every piece, however large.
 * Many small ones end where the memory of the whole engine does.
 */
function openWorld(machine: Machine, memoryBytes: number, mayGoOn: () => boolean): { runtime: QuickJSRuntime; context: QuickJSContext } {
  const interruptHandler = (running: QuickJSRuntime): boolean => {
    if (mayGoOn()) return false
    // No `catch` gets the error that stops a run, unless there is no memory to write that error down. An async function still
    // makes a refused promise of it, so code that starts them in a loop goes on until it has too many `stops`.
    running.setMemoryLimit(-1)
    return true
  }
  machine.time = randomTime()
  const runtime = machine.quickjs.newRuntime({ memoryLimitBytes: memoryBytes, maxStackSizeBytes: STACK_BYTES, interruptHandler })
  const context = runtime.newContext()
  if (machine.isExhausted) throw new Error('There is no memory for another world.')
  // When the memory grows during a job, the library loses sight of the world the job ran in and opens another one, which
  // nobody closes: the engine would stop at the end of the run. There is only this one.
  runtime.newContext = () => context
  return { runtime, context }
}

async function runIn(machine: Machine, { limits, task, prelude }: TextJob, code: string, host: TextHost, log: string[]): Promise<string> {
  if (machine.isBroken) throw lost()
  const startedAt = Date.now()
  const deadline = performance.now() + limits.timeMs
  let steps = 0
  let calls = 0
  /** Characters of the requests that the app still works on. Inside they can cost far less than they do in the app. */
  let asking = 0
  /** Set once. From then on nothing inside goes on: code that catches the first stop is stopped again at once. */
  let ended: RunEnded | undefined
  let isOver = false
  /** Until then only the prelude runs, which belongs to the app. */
  let hasCode = false
  let wake = () => {}

  const end = (why: RunEnded): RunEnded => (ended ??= why)
  /** Another run may have had the engine meanwhile. Time stands still in a run, as if it had only just begun. */
  const takeTurn = () => {
    machine.isExhausted = false
    machine.stops = 0
    machine.time = startedAt
  }
  const mayGoOn = (): boolean => {
    if (ended) {
      machine.stops += 1
      return false
    }
    steps += 1
    // Code can catch the lack of memory and ask again without end. Each time takes far longer than a step should.
    if (machine.isExhausted) end(tooMuchMemory(machine))
    else if (steps > limits.steps) end(byCode('too-many-steps', 'It calculated for too long and was stopped.'))
    else if (performance.now() > deadline) end(byCode('too-slow', TOO_SLOW))
    else return true
    return false
  }

  let world: ReturnType<typeof openWorld>
  machine.isExhausted = false
  try {
    world = openWorld(machine, limits.memoryBytes, mayGoOn)
  } catch {
    machine.isFull = machine.isExhausted
    breakMachine(machine)
    throw lost()
  }
  takeTurn()
  const { runtime, context } = world
  const waiting = new Set<QuickJSDeferredPromise>()
  const handles: QuickJSHandle[] = []
  const own = (handle: QuickJSHandle): QuickJSHandle => {
    handles.push(handle)
    return handle
  }
  const wakeUp = () => wake()
  machine.sleepers.add(wakeUp)
  const timer = setTimeout(() => {
    end(byCode('too-slow', TOO_SLOW))
    wake()
  }, limits.timeMs)

  const check = () => {
    if (ended) throw ended
    if (machine.isBroken) throw machine.isFull ? tooMuchMemory(machine) : lost()
  }
  /** Ends the run after an error of any kind, and says why it is over. */
  const fail = (error: unknown): RunEnded => {
    if (error instanceof RunEnded) return end(error)
    if (isTrap(error)) {
      const why = end(byCode('ended-by-host', 'It broke the engine, which was thrown away.'))
      breakMachine(machine)
      return why
    }
    return ended ?? end(tooMuchMemory(machine))
  }
  const tidy = (work: () => void) => {
    if (machine.isBroken) return
    try {
      work()
    } catch {
      breakMachine(machine)
    }
  }
  const faultOf = (reason: CodeFaultReason, message: string) =>
    message.includes('out of memory') ? tooMuchMemory(machine) : byCode(reason, message || 'It stopped with an error.')
  const failWith = (error: QuickJSHandle): never => {
    own(error)
    check()
    // This can run code again, because a name and a message can be functions in disguise.
    const message = describe(context, error)
    check()
    throw faultOf('threw', message)
  }
  const use = (result: ReturnType<QuickJSContext['evalCode']>): QuickJSHandle => (result.error ? failWith(result.error) : own(result.value))
  /** Text for the inside. Without room for it the engine answers with something that is no text. */
  const give = (text: string): QuickJSHandle => {
    const handle = context.newString(text)
    if (context.typeof(handle) === 'string') return handle
    handle.dispose()
    throw tooMuchMemory(machine)
  }

  const newPromise = (): QuickJSDeferredPromise => {
    const before = machine.memory.buffer
    try {
      return context.newPromise()
    } catch (error) {
      // The library reads the old memory when it grows during this. No code is to blame for that.
      throw machine.memory.buffer === before ? error : lost()
    }
  }

  const answer = (deferred: QuickJSDeferredPromise, text: string) => {
    waiting.delete(deferred)
    // The run may have ended while the app was still working on this.
    if (isOver || machine.isBroken) return
    takeTurn()
    let value: QuickJSHandle | undefined
    try {
      value = give(text)
      deferred.resolve(value)
    } catch (error) {
      fail(error)
    }
    tidy(() => {
      value?.dispose()
      deferred.dispose()
    })
    wake()
  }

  /** A function for the inside. What goes wrong in it ends the run, because an error that only went inside could be caught there. */
  const offer = (name: string, work: (value: QuickJSHandle) => QuickJSHandle | undefined): QuickJSHandle =>
    own(context.newFunction(name, (value) => {
      if (ended) return undefined
      try {
        return work(value)
      } catch (error) {
        fail(error)
        return undefined
      }
    }))

  try {
    const ask = offer('ask', (request) => {
      calls += 1
      if (calls > limits.calls) throw byCode('too-many-calls', `It asked the app more than ${limits.calls} times in one run.`)
      const text = readText(context, request)
      asking += text.length
      if (asking > MAX_TEXT) throw byCode('too-much-text', 'It asked the app for too much at once.')
      const deferred = newPromise()
      waiting.add(deferred)
      void Promise.resolve()
        .then(() => host.call(text))
        .finally(() => {
          asking -= text.length
        })
        .then((given) => answer(deferred, given), () => answer(deferred, UNAVAILABLE))
      return deferred.handle
    })
    const note = offer('note', (line) => {
      if (log.length < MAX_LOG.lines) log.push(readText(context, line, MAX_LOG.characters))
      return undefined
    })

    const open = use(context.evalCode(INSIDE, 'sandbox.js', { type: 'global' }))
    const nicer = prelude === undefined ? context.undefined : use(context.evalCode(`(${prelude}\n)`, 'prelude.js', { type: 'global' }))
    const start = use(context.callFunction(open, context.undefined, ask, note, nicer))
    check()
    hasCode = true
    const loading = use(context.evalCode(code, CODE_FILE, { type: 'module' }))
    const running = use(context.callFunction(start, context.undefined, loading, own(give(task))))

    for (;;) {
      check()
      while (runtime.hasPendingJob()) {
        const done = runtime.executePendingJobs(JOBS_AT_ONCE)
        if (done.error) failWith(done.error)
        check()
      }
      const state = context.getPromiseState(running)
      if (state.type === 'fulfilled') {
        const text = readText(context, own(state.value))
        const failure = failureIn(text)
        if (failure) throw faultOf(failure.reason, failure.message)
        return text
      }
      if (state.type === 'rejected') failWith(state.error)
      if (waiting.size === 0) throw byCode('never-settles', 'It waits for something that never happens.')
      await new Promise<void>((resolve) => {
        wake = resolve
      })
      takeTurn()
    }
  } catch (error) {
    const why = fail(error)
    throw hasCode || why.failure.fault === 'sandbox' ? why : notStarted(`It stopped before the code was loaded: ${why.message}`)
  } finally {
    isOver = true
    clearTimeout(timer)
    machine.sleepers.delete(wakeUp)
    tidy(() => {
      for (const deferred of waiting) deferred.dispose()
      for (const handle of handles.reverse()) if (handle.alive) handle.dispose()
      context.dispose()
      // Stops the engine when something is still in use. A test counts how often an engine is started, so that this shows.
      runtime.dispose()
    })
  }
}

/** Lets runs in while their memory fits into the room, in the order they came. A crowd waits, so it never makes a run fail. */
function createRoom() {
  let used = 0
  let queue: { readonly bytes: number; readonly enter: () => void }[] = []
  const letIn = () => {
    for (let next = queue[0]; next && used + next.bytes <= ROOM_BYTES; next = queue[0]) {
      used += next.bytes
      queue.shift()
      next.enter()
    }
  }
  return {
    /** False when it took too long. */
    enter: (bytes: number) => new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        queue = queue.filter((item) => item !== visitor)
        resolve(false)
        letIn()
      }, WAIT_MS)
      const visitor = {
        bytes,
        enter: () => {
          clearTimeout(timer)
          resolve(true)
        },
      }
      queue.push(visitor)
      letIn()
    }),
    leave(bytes: number): void {
      used -= bytes
      letIn()
    },
  }
}

/** One engine for one place. Every run gets a fresh world in it, so nothing that a run leaves behind is there for the next. */
export function createEngine(loadModule: () => Promise<WebAssembly.Module>): RunText {
  const codes = new Map<string, string>()
  const room = createRoom()
  let ready: Machine | null = null
  let starting: Promise<Machine> | null = null

  async function readyMachine(): Promise<Machine> {
    if (isUsable(ready)) return ready
    ready = null
    starting ??= inTime(async () => newMachine(await loadModule())).finally(() => {
      starting = null
    })
    try {
      ready = await starting
      return ready
    } catch (error) {
      throw notStarted(`The engine could not start: ${messageOf(error)}`)
    }
  }

  async function codeOf(digest: string, host: TextHost): Promise<string> {
    const known = codes.get(digest)
    if (known !== undefined) return known
    let code: string
    try {
      code = await inTime(() => host.code())
    } catch {
      throw notStarted('The app did not hand over the source.')
    }
    if (code.length > MAX_TEXT) throw byCode('too-much-text', 'The source is longer than 2 MB.')
    codes.set(digest, code)
    for (const oldest of codes.keys()) {
      if (codes.size <= KEPT_CODES) break
      codes.delete(oldest)
    }
    return code
  }

  return async (job, host) => {
    const cold = !isUsable(ready) || !codes.has(job.digest)
    const { memoryBytes } = job.limits
    const log: string[] = []
    if (!await room.enter(memoryBytes)) return { ...sandboxFault('busy', 'The sandbox had too much to do at once.'), log, cold }
    let machine: Machine | null = null
    try {
      // The code first: while the app looks for it, another run could break the engine.
      const code = await codeOf(job.digest, host)
      machine = await readyMachine()
      machine.runs += 1
      return { ok: true, json: await runIn(machine, job, code, host, log), log, cold }
    } catch (error) {
      return { ...(error instanceof RunEnded ? error.failure : sandboxFault('lost', LOST)), log, cold }
    } finally {
      if (machine) machine.runs -= 1
      // Its memory is free now, and not only when the next run comes.
      if (!isUsable(ready)) ready = null
      room.leave(memoryBytes)
    }
  }
}
