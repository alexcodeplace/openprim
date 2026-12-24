import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { never, source, trial, type Trial } from '../../tests/trial.js'

// The built file, because only the build puts the thread and the engine beside it.
const dist = new URL('../../dist/adapters/', import.meta.url)
const { threadSandbox } = await import(/* @vite-ignore */ new URL('node.js', dist).href) as typeof import('./node.js')

const sandbox = threadSandbox()
const go = (body: string, options?: Trial) => sandbox.run(...trial(source(body), options))

/** Works inside the engine where nothing can interrupt it. */
const DEAF = 'Array.prototype.indexOf.call({ length: 2 ** 53 - 1 }, 1);'

afterEach(() => { vi.useRealTimers() })

describe('threadSandbox', () => {
  it('runs code in a thread, and the app answers it', async () => {
    expect(await go("host.log('hello'); return [input, await host.call('get', 'a')];", { input: 1, call: async (method, args) => [method, ...args] }))
      .toMatchObject({ ok: true, value: [1, ['get', 'a']], log: ['hello'] })
  })

  it('has nothing of the server in it', async () => {
    expect(await go("return [typeof process, typeof require, typeof (() => {}).constructor('return globalThis.process')()];"))
      .toMatchObject({ ok: true, value: ['undefined', 'undefined', 'undefined'] })
  })

  it('passes the prelude on', async () => {
    const nicer = threadSandbox({ prelude: "(host) => ({ greet: (name) => host.call('greet', name) })" })
    expect(await nicer.run(...trial(source("return await host.greet('Dana');"), { call: async (_method, [name]) => `Hello ${String(name)}` })))
      .toMatchObject({ ok: true, value: 'Hello Dana' })
  })

  it('ends code that cannot be interrupted, and starts again', async () => {
    const before = performance.now()
    expect(await go(DEAF)).toMatchObject({ ok: false, fault: 'code', reason: 'ended-by-host' })
    expect(performance.now() - before).toBeLessThan(15_000)
    expect(await go('return 1;')).toMatchObject({ ok: true, value: 1, cold: true })
  })

  it('ends code that starts async functions without end', async () => {
    expect(await go('const again = async () => {}; for (;;) again();')).toMatchObject({ ok: false, fault: 'code' })
    expect(await go('return 1;')).toMatchObject({ ok: true, value: 1 })
  })

  it('takes no time from the server and from other places meanwhile', async () => {
    await go('return 1;', { place: 'shop-2 trial' })
    const deaf = go(DEAF)
    expect(await go('return 1;', { place: 'shop-2 trial' })).toMatchObject({ ok: true, value: 1 })
    expect(await deaf).toMatchObject({ ok: false, reason: 'ended-by-host' })
    expect(await go('return 1;', { place: 'shop-2 trial', digest: 'again' })).toMatchObject({ ok: true, value: 1 })
  })

  it('blames one run when the thread is ended, and not the ones that wait', async () => {
    let asked = () => {}
    const isWaiting = new Promise<void>((resolve) => { asked = resolve })
    const waiting = go("await host.call('get');", { call: () => { asked(); return never() }, limits: { timeMs: 50_000 } })
    await isWaiting
    expect(await go(DEAF)).toMatchObject({ ok: false, fault: 'code', reason: 'ended-by-host' })
    expect(await waiting).toMatchObject({ ok: false, fault: 'sandbox', reason: 'lost' })
  })

  it('blames code that asks for something first and then cannot be interrupted', async () => {
    const call = (method: string) => (method === 'b' ? Promise.resolve(1) : never())
    expect(await go(`host.call('a'); await host.call('b'); ${DEAF}`, { call })).toMatchObject({ ok: false, fault: 'code', reason: 'ended-by-host' })
  })

  it('lets code wait for the app for longer than it may be silent', async () => {
    const call = () => new Promise((resolve) => setTimeout(resolve, 3_500, 1))
    expect(await go("return await host.call('get');", { call, limits: { timeMs: 20_000 } })).toMatchObject({ ok: true, value: 1 })
  })

  it('ends a run that waits for an answer that never comes', async () => {
    expect(await go("await host.call('get');", { call: never, limits: { timeMs: 200 } })).toMatchObject({ ok: false, fault: 'code', reason: 'too-slow' })
  })

  it('answers in the request that started the run', async () => {
    const request = new AsyncLocalStorage<string>()
    const call = async () => request.getStore() ?? null
    const results = await Promise.all(['first', 'second'].map((name) => request.run(name, () => go("return await host.call('get');", { call }))))
    expect(results.map((result) => result.ok && result.value)).toEqual(['first', 'second'])
  })

  it('blames nobody when the app does not hand over the source', async () => {
    const [job, host] = trial('')
    expect(await sandbox.run(job, { ...host, code: () => Promise.reject(new Error('no database')) })).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started' })
  })

  it('has only so many threads at once, and ends an idle one for a new place', async () => {
    const small = threadSandbox({ maxPlaces: 1 })
    const run = (place: string, body: string, options?: Trial) => small.run(...trial(source(body), { place, ...options }))
    const waiting = run('a', "await host.call('get');", { call: never, limits: { timeMs: 4_000 } })
    expect(await run('b', 'return 1;')).toMatchObject({ ok: false, fault: 'sandbox', reason: 'busy' })
    expect(await waiting).toMatchObject({ ok: false, reason: 'too-slow' })
    expect(await run('b', 'return 1;')).toMatchObject({ ok: true, value: 1 })
    expect(await run('a', 'return 1;')).toMatchObject({ ok: true, value: 1, cold: true })
  })

  it('ends a thread that nobody needed for a minute', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const own = threadSandbox()
    const [job, host] = trial(source('return 1;'))
    expect(await own.run(job, host)).toMatchObject({ ok: true, cold: true })
    vi.advanceTimersByTime(50_000)
    expect(await own.run(job, host)).toMatchObject({ ok: true, cold: false })
    vi.advanceTimersByTime(61_000)
    expect(await own.run(job, host)).toMatchObject({ ok: true, cold: true })
  })
})

describe('the thread itself', () => {
  /** A thread that does this for each run, in place of the real one. */
  const inThread = (work: string) => threadSandbox({
    worker: new URL(`data:text/javascript,${encodeURIComponent(`import { parentPort } from 'node:worker_threads'
      const done = (run, value) => parentPort.postMessage({ type: 'done', run, result: { ok: true, json: JSON.stringify({ value }), log: [], cold: false } })
      parentPort.on('message', ({ type, run }) => { if (type === 'run') { ${work} } })`)}`),
  }).run(...trial(''))

  it('has an empty environment', async () => {
    process.env.SANDBOX_TEST_SECRET = 'secret'
    try {
      expect(await inThread('done(run, Object.keys(process.env))')).toMatchObject({ ok: true, value: [] })
    } finally {
      delete process.env.SANDBOX_TEST_SECRET
    }
  })

  it('is ended when it takes too much memory', async () => {
    // Nobody counts its silence, so that only the memory can end it, however slow the server is.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    // The real thread asks for the source before it runs any code.
    const fill = "parentPort.postMessage({ type: 'pong' }); const all = []; for (;;) all.push(new Array(100_000).fill(1))"
    expect(await inThread(fill)).toMatchObject({ ok: false, fault: 'code', reason: 'ended-by-host', message: expect.stringContaining('memory') })
  })

  it('can be at another address', async () => {
    const moved = threadSandbox({ worker: new URL('node-thread.js', dist) })
    expect(await moved.run(...trial(source('return 1;')))).toMatchObject({ ok: true, value: 1 })
  })

  it.each([
    ['is not there', new URL('no-such-file.js', dist)],
    ['has an address that no thread can have', new URL('https://example.com/thread.js')],
    ['ends at once', new URL('data:text/javascript,')],
    ['takes too much memory before its first word', new URL('data:text/javascript,const all = []; for (;;) all.push(new Array(100_000).fill(1))')],
  ])('that %s is no fault of the code', async (_case, worker) => {
    expect(await threadSandbox({ worker }).run(...trial(''))).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started', cold: true })
  })

  it('that never says a word is no fault of the code', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const result = inThread('')
    // The run gets into its thread a moment after the thread starts, and only then the silence counts.
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await result).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started' })
  })
})

it('runs the first example of the README, and lets the app end after it', async () => {
  const [, example = ''] = /```ts\n([\s\S]*?)```/.exec(await readFile(new URL('../../README.md', import.meta.url), 'utf8')) ?? []
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', example], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    timeout: 30_000,
  })
  expect(stdout).toContain('Hello Dana from Haifa')
})
