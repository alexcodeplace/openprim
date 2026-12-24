import { describe, expect, it, vi } from 'vitest'
import { openEngine } from '../tests/open-engine.js'
import { MB, never, source, trial, type Trial } from '../tests/trial.js'
import { SandboxCallError, type CodeFaultReason, type SandboxHost } from './index.js'

const { sandbox } = openEngine()
const run = (code: string, options?: Trial) => sandbox.run(...trial(code, options))
const go = (body: string, options?: Trial) => run(source(body), options)

const FILL = "let text = 'tide'; for (;;) text = text.repeat(2);"

describe('code in the sandbox', () => {
  it('gets its input and gives an answer', async () => {
    expect(await go('return { sum: input.a + input.b };', { input: { a: 2, b: 3 } })).toMatchObject({ ok: true, value: { sum: 5 }, log: [] })
    expect(await go('')).toMatchObject({ ok: true, value: null })
  })

  it('asks the app, one question after the other or side by side', async () => {
    const asked: unknown[] = []
    const call = async (method: string, args: readonly unknown[]) => {
      asked.push([method, ...args])
      await new Promise((resolve) => setTimeout(resolve, 5))
      return asked.length
    }
    const result = await go(`const first = await host.call('posts.list', { type: 'post' });
      const both = await Promise.all([host.call('get', 'a'), host.call('set', 'a', 1)]); return [first, both.length];`, { call })
    expect(result).toMatchObject({ ok: true, value: [1, 2] })
    expect(asked).toEqual([['posts.list', { type: 'post' }], ['get', 'a'], ['set', 'a', 1]])
  })

  it('can catch a refusal of the app, and fails with it when it does not', async () => {
    const call = () => Promise.reject(new SandboxCallError('not-allowed', 'Nobody allowed this.'))
    expect(await go("try { await host.call('get'); } catch (error) { return [error.code, error.message]; }", { call })).toMatchObject({ ok: true, value: ['not-allowed', 'Nobody allowed this.'] })
    expect(await go("await host.call('get');", { call })).toMatchObject({ ok: false, fault: 'code', reason: 'threw', message: expect.stringContaining('Nobody allowed this.') })
  })

  it('writes a log, and not without end', async () => {
    const result = await go("host.log('read', { id: 7 }, 3, new Error('odd')); for (let line = 0; line < 100; line += 1) host.log('x'.repeat(2000));")
    expect(result.log[0]).toBe('read {"id":7} 3 Error: odd')
    expect(result.log).toHaveLength(50)
    expect(result.log[1]).toHaveLength(500)
  })

  it('keeps its log when it fails', async () => {
    expect(await go("host.log('before'); throw new Error('x');")).toMatchObject({ ok: false, log: ['before'] })
  })

  it.each<[what: string, code: string, reason: CodeFaultReason, message: string, name?: string]>([
    ['throws', source("throw new TypeError('No such tide');"), 'threw', 'TypeError: No such tide'],
    ['throws no error at all', source('throw null;'), 'threw', 'null'],
    ['says where it threw', source("throw new Error('x');"), 'threw', 'code.js'],
    ['cannot be read', 'export default {', 'threw', 'SyntaxError'],
    ['throws while it loads', "throw new Error('early'); export default {};", 'threw', 'early'],
    ['imports something', "import fs from 'node:fs'; export default { go() {} };", 'threw', ''],
    ['exports nothing', 'const a = 1;', 'no-function', 'has to export'],
    ['exports nothing useful', 'export default 5;', 'no-function', 'has to export'],
    ['lacks the function', 'export default {};', 'no-function', 'no function "go"'],
    ['has something else under the name', 'export default { go: 1 };', 'no-function', 'no function "go"'],
    ['asks for a function that every object has', 'export default {};', 'no-function', 'no function "toString"', 'toString'],
    ['gives a function', source('return () => 1;'), 'bad-answer', ''],
    ['gives a number that JSON does not have', source('return 1n;'), 'bad-answer', ''],
    ['gives a circle', source('const loop = {}; loop.self = loop; return loop;'), 'bad-answer', ''],
    ['waits for nothing', source('await new Promise(() => {});'), 'never-settles', 'never happens'],
  ])('that %s fails, and says why', async (_case, code, reason, message, name = 'go') => {
    const result = await run(code, { name })
    expect(result).toMatchObject({ ok: false, fault: 'code', reason })
    expect(result.ok || result.message).toContain(message)
  })

  it('has short messages, also when it breaks how they are cut', async () => {
    const result = await run(source("throw new Error('x'.repeat(5000));", "String.prototype.slice = function () { return String(this) };"))
    expect(result.ok || result.message.length).toBe(500)
  })

  it('has short messages', async () => {
    const result = await go("throw new Error('x'.repeat(5000));")
    expect(result.ok || result.message.length).toBe(500)
  })
})

describe('code that wants to get out', () => {
  it('finds nothing but the language', async () => {
    const names = [
      'fetch', 'process', 'require', 'module', 'Deno', 'Bun', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'WebAssembly',
      'XMLHttpRequest', 'WebSocket', 'document', 'window', 'self', 'caches', 'crypto', 'performance', 'navigator', 'console', 'std', 'os',
    ]
    expect(await go('return input.filter((name) => typeof globalThis[name] !== "undefined");', { input: names })).toMatchObject({ ok: true, value: [] })
  })

  it('imports nothing, also not later', async () => {
    expect(await go("try { await import('node:fs'); return 'open'; } catch { return 'refused'; }")).toMatchObject({ ok: true, value: 'refused' })
  })

  const refuse = async () => {
    throw new SandboxCallError('not-allowed', 'No.')
  }
  const breakDown = async () => {
    throw new Error('no database')
  }
  it.each<[way: string, body: string, call?: SandboxHost['call']]>([
    ['the constructor of a function', "return typeof (() => {}).constructor('return globalThis.process')();"],
    ['the constructor of an async function', "return typeof await (async () => {}).constructor('return globalThis.process')();"],
    ['the constructor of a generator', "return typeof (function* () {}).constructor('yield globalThis.process')().next().value;"],
    ['a function of the host', "return typeof host.log.constructor('return globalThis.process')();"],
    ['the constructor of an answer', "return typeof (await host.call('get')).constructor.constructor('return globalThis.process')();"],
    ['the promise of an answer', "return typeof host.call('get').constructor.constructor('return globalThis.process')();"],
    ['an error of the app', "try { await host.call('get'); } catch (error) { return typeof error.constructor.constructor('return globalThis.process')(); }", refuse],
    ['an answer the app could not give', "try { await host.call('get'); } catch (error) { return typeof error.constructor.constructor('return globalThis.process')(); }", breakDown],
    ['eval', "return typeof (0, eval)('globalThis.process');"],
    ['this', 'return typeof Function("return this")().process;'],
  ])('finds the same behind %s', async (_way, body, call = async () => ({ a: 1 })) => {
    expect(await go(body, { call })).toMatchObject({ ok: true, value: 'undefined' })
  })

  it('changes no object of the app and none of its own next run', async () => {
    const received: unknown[] = []
    const pollute = `const bad = JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}');
      Object.prototype.polluted = 'yes'; Array.prototype.map = () => 'mine'; globalThis.kept = 'yes';
      await host.call('save', bad); return bad;`
    expect(await go(pollute, { digest: 'same', call: async (_method, args) => { received.push(...args) } })).toMatchObject({ ok: true })
    expect(received).toHaveLength(1)
    expect(({} as { polluted?: string }).polluted).toBeUndefined()
    expect(await go('return [typeof ({}).polluted, typeof globalThis.kept, [1].map((n) => n + 1)];')).toMatchObject({ ok: true, value: ['undefined', 'undefined', [2]] })
  })

  it.each([
    ['promises', 'const again = async () => { for (;;) await 1; }; await again();'],
    ['promises that catch everything', 'const again = () => Promise.resolve().then(again, again); await again(); for (;;) { try { await again(); } catch {} }'],
    ['a loop that catches everything', 'for (;;) { try { for (;;) {} } catch {} }'],
    ['a loop that ends in finally', 'for (;;) { try { for (;;) {} } finally { continue; } }'],
    ['a loop in a getter', 'const o = { get x() { for (;;) {} } }; return o.x;'],
    ['an error whose name never ends', 'throw { get name() { for (;;) {} }, get message() { for (;;) {} } };'],
    ['an error whose trace never ends', 'throw { get stack() { for (;;) {} } };'],
    ['an answer that never ends', 'return { toJSON() { for (;;) {} } };'],
    ['a question that never ends', "await host.call('set', { toJSON() { for (;;) {} } });"],
    ['a slow pattern', "return /^(a+)+$/.test('a'.repeat(60) + 'b');"],
    ['async functions', 'const again = async () => {}; for (;;) again();'],
  ])('is stopped in %s', async (_way, body) => {
    expect(await go(body)).toMatchObject({ ok: false, fault: 'code' })
    expect(await go('return 1;')).toMatchObject({ ok: true, value: 1 })
  })

  it('is stopped after its steps, inside and outside of a function', async () => {
    expect(await go('for (;;) {}')).toMatchObject({ ok: false, fault: 'code', reason: 'too-many-steps' })
    expect(await run('for (;;) {} export default {};')).toMatchObject({ ok: false, fault: 'code', reason: 'too-many-steps' })
    expect(await go('const again = async () => {}; for (;;) again();')).toMatchObject({ ok: false, fault: 'code', reason: 'too-many-steps' })
  })

  it('is stopped after its time, also while it calculates', async () => {
    expect(await go('for (;;) {}', { limits: { steps: 10_000_000, timeMs: 50 } })).toMatchObject({ ok: false, fault: 'code', reason: 'too-slow' })
  })

  it.each([
    ['a list', 'const all = []; for (;;) all.push(new Array(1000).fill(1));'],
    ['a text', FILL],
    ['a block', 'const all = []; for (;;) all.push(new Uint8Array(1_000_000));'],
    ['caught errors', "const all = []; for (;;) { try { all.push('x'.repeat(1_000_000)); } catch {} }"],
    ['caught errors about small pieces', "const all = []; for (;;) { try { all.push('x'.repeat(200)); } catch {} }"],
  ])('gets no more memory than it may have, in %s', async (_way, body) => {
    const result = await go(body, { limits: { steps: 1_000, timeMs: 60_000 } })
    expect(result).toMatchObject({ ok: false, fault: 'code' })
    expect(['too-much-memory', 'too-many-steps']).toContain(result.ok || result.reason)
    expect(await go('return 1;')).toMatchObject({ ok: true, value: 1 })
  })

  it('is stopped when there is no room for an answer of the app', async () => {
    const body = "const all = []; while (all.length < 38) all.push(new Uint8Array(1_000_000)); return (await host.call('long')).length;"
    expect(await go(body, { call: async () => '€'.repeat(2_000_000), limits: { memoryBytes: 16 * MB } })).toMatchObject({ ok: false, fault: 'code', reason: 'too-much-memory' })
    expect(await go('return 1;')).toMatchObject({ ok: true, value: 1 })
  })

  it('gets no endless stack', async () => {
    expect(await go('const down = (n) => down(n + 1) + 1; return down(0);')).toMatchObject({ ok: false, fault: 'code' })
    expect(await go("return JSON.stringify(JSON.parse('['.repeat(100_000)));")).toMatchObject({ ok: false, fault: 'code' })
    expect(await go('let deep = []; for (let n = 0; n < 200_000; n += 1) deep = [deep]; return deep;')).toMatchObject({ ok: false, fault: 'code' })
    expect(await go('return 1;')).toMatchObject({ ok: true, value: 1 })
  })

  it('cannot hand over a huge text, and cannot catch that', async () => {
    const huge = "'x'.repeat(3_000_000)"
    expect(await go(`return ${huge};`)).toMatchObject({ ok: false, fault: 'code', reason: 'too-much-text' })
    const asked: string[] = []
    const call = async (method: string) => { asked.push(method) }
    expect(await go(`try { await host.call('set', ${huge}); } catch {} return 'went on';`, { call })).toMatchObject({ ok: false, fault: 'code', reason: 'too-much-text' })
    expect(asked).toEqual([])
  })

  it('cannot hand over a long line for the log', async () => {
    const result = await run(source("host.log('x');", "String.prototype.slice = () => 'x'.repeat(1_000_000);"))
    expect(result).toMatchObject({ ok: false, fault: 'code', reason: 'too-much-text', log: [] })
  })

  it('cannot ask the app for too much at once', async () => {
    const asked: unknown[] = []
    const call = async (_method: string, args: readonly unknown[]) => { asked.push(args.length); return 1 }
    // Cheap inside, where the list repeats one object.
    const many = 'const list = new Array(300_000).fill({}); const ask = () => host.call("save", list);'
    expect(await go(`${many} await Promise.all([ask(), ask(), ask()]);`, { call })).toMatchObject({ ok: false, fault: 'code', reason: 'too-much-text' })
    expect(asked.length).toBeLessThan(3)
    expect(await go(`${many} return [await ask(), await ask(), await ask()];`, { call })).toMatchObject({ ok: true, value: [1, 1, 1] })
  })

  it('asks the app only so often', async () => {
    let asked = 0
    const call = async () => { asked += 1 }
    expect(await go('for (;;) { try { await host.call("get"); } catch {} }', { call, limits: { calls: 5 } }))
      .toMatchObject({ ok: false, fault: 'code', reason: 'too-many-calls', message: expect.stringContaining('more than 5 times') })
    expect(asked).toBe(5)
    asked = 0
    expect(await go('await Promise.all(Array.from({ length: 50 }, () => host.call("get")));', { call, limits: { calls: 5 } })).toMatchObject({ ok: false, reason: 'too-many-calls' })
    expect(asked).toBe(5)
    asked = 0
    expect(await go('await host.call("get");', { call, limits: { calls: 0 } })).toMatchObject({ ok: false, reason: 'too-many-calls' })
    expect(asked).toBe(0)
  })

  // A failure that looks like an accident of the app would never pause the code.
  it.each([
    ['JSON', "JSON.stringify = () => 'no json'; JSON.parse = () => null;"],
    ['promises', 'Promise.prototype.then = function () { return 5; }; Promise.resolve = () => 5;'],
    ['objects', 'Object.prototype.toJSON = () => undefined; Object.assign = () => null; Object.hasOwn = () => true;'],
    ['texts', 'String.prototype.includes = () => { throw 1; }; Array.prototype.find = () => { throw 1; }; Error.prototype.toString = () => { throw 1; };'],
    ['pieces of texts', "String.prototype.slice = () => ({}); Array.prototype.join = () => 7;"],
  ])('is to blame when it breaks %s for itself', async (_what, before) => {
    for (const body of ['return { a: 1 };', "throw new Error('x');", "return await host.call('get');", "host.log('x');"]) {
      const result = await run(source(body, before))
      expect(result.ok || result.fault).not.toBe('sandbox')
    }
  })
})

describe('the clock', () => {
  it('stands still at the start of the run, in UTC, wherever the server is', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'Asia/Kolkata'
    try {
      expect(new Date().getTimezoneOffset()).toBe(-330)
      const before = Date.now()
      const result = await go(`const start = Date.now(); for (let n = 0; n < 100_000; n += 1); await host.call('wait');
        return { start, passed: Date.now() - start, now: new Date().getTime() - start, offset: new Date(start).getTimezoneOffset(), day: new Date(2020, 0, 1).toISOString() };`,
      { call: () => new Promise((resolve) => setTimeout(resolve, 30, null)) })
      expect(result).toMatchObject({ ok: true, value: { passed: 0, now: 0, offset: 0, day: '2020-01-01T00:00:00.000Z' } })
      const { start } = (result as { value: { start: number } }).value
      expect(start).toBeGreaterThanOrEqual(before)
      expect(start).toBeLessThanOrEqual(Date.now())
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('is each run its own, also when they take turns', async () => {
    const body = "const start = Date.now(); await host.call('wait'); return Date.now() - start;"
    const call = () => new Promise((resolve) => setTimeout(resolve, 20, null))
    const first = go(body, { call })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(await Promise.all([first, go(body, { call })])).toMatchObject([{ value: 0 }, { value: 0 }])
  })

  it('does not decide what is random', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 })
    try {
      const [first, second] = [await go('return [Date.now(), Math.random()];'), await go('return [Date.now(), Math.random()];')]
      expect(first).toMatchObject({ ok: true, value: [1_700_000_000_000, expect.any(Number)] })
      expect(second).toMatchObject({ ok: true, value: [1_700_000_000_000, expect.any(Number)] })
      expect(first).not.toEqual(second)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a prelude', () => {
  it('gives the code what it returns', async () => {
    const { sandbox: nicer } = openEngine("(host) => ({ greet: (name) => host.call('greet', name) }) // the interface of this app")
    const call = async (method: string, [name]: readonly unknown[]) => `${method} ${String(name)}`
    expect(await nicer.run(...trial(source("return [await host.greet('Dana'), typeof host.call];"), { call }))).toMatchObject({ ok: true, value: ['greet Dana', 'undefined'] })
  })

  it.each([
    ['cannot be read', '(host) => {'],
    ['throws', "() => { throw new Error('my mistake'); }"],
    ['is no function', '5'],
    ['never ends', '() => { for (;;) {} }'],
  ])('that %s is no fault of the code', async (_case, prelude) => {
    const { sandbox: broken } = openEngine(prelude)
    expect(await broken.run(...trial(source('return 1;')))).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started' })
  })
})

describe('the engine', () => {
  it('starts once, however a run ends', async () => {
    const { sandbox: own, started } = openEngine()
    const ways: [string, Trial?][] = [
      ['return 1;'], ["throw new Error('x');"], ['for (;;) {}'], ["await host.call('get');"], ['await new Promise(() => {});'],
      ["await host.call('get');", { call: never, limits: { timeMs: 30 } }],
      ['for (;;) {}', { limits: { steps: 10_000_000, timeMs: 30 } }],
      ["host.call('a'); host.call('b'); return 1;", { call: never }],
      ["host.call('a'); for (;;) {}", { call: never }],
      ["for (;;) await host.call('a');", { limits: { calls: 3 } }],
      ["host.call('a'); await host.call('b', 'x'.repeat(3_000_000));", { call: never }],
      ["return 'x'.repeat(3_000_000);"], ['return 1n;'], ['return () => 1;'], ["host.log('x');", { name: 'missing' }], ['}'],
      ["await host.call('a');", { call: () => Promise.reject(new Error('x')) }],
      ['const loop = {}; loop.self = loop; globalThis.loop = loop; return loop;'],
      // More than the engine has at first, so its memory grows while the code runs.
      ["const all = []; while (all.length < 13) all.push('x'.repeat(1_000_000)); return all.length;", { limits: { memoryBytes: 16 * MB } }],
    ]
    for (const [body, options] of [...ways, ...ways]) {
      const result = await own.run(...trial(source(body), options))
      expect(result.ok || result.fault, body).not.toBe('sandbox')
      expect(started(), body).toBe(1)
    }
  })

  it('is new after its memory ran out', async () => {
    const { sandbox: own, started } = openEngine()
    expect(await own.run(...trial(source(FILL)))).toMatchObject({ ok: false, fault: 'code', reason: 'too-much-memory' })
    expect(await own.run(...trial(source('return 1;')))).toMatchObject({ ok: true, cold: true })
    expect(started()).toBe(2)
  })

  it('stays the only one while something runs in it, also after its memory ran out', async () => {
    const { sandbox: own, started } = openEngine()
    let asked = () => {}
    let give = (_value: unknown) => {}
    const isWaiting = new Promise<void>((resolve) => { asked = resolve })
    const waiting = own.run(...trial(source("return await host.call('get');"), {
      call: () => {
        asked()
        return new Promise((resolve) => { give = resolve })
      },
    }))
    await isWaiting
    await own.run(...trial(source(FILL)))
    expect(await own.run(...trial(source('return 1;')))).toMatchObject({ ok: true })
    expect(started()).toBe(1)
    give(2)
    expect(await waiting).toMatchObject({ ok: true, value: 2 })
  })

  it('blames the run that waits with all of the memory, and not the next one', async () => {
    const { sandbox: own } = openEngine()
    let asked = () => {}
    const isWaiting = new Promise<void>((resolve) => { asked = resolve })
    const fill = `const all = []; for (const size of [1_000_000, 100_000, 20_000]) { try { for (;;) all.push(new Uint8Array(size)); } catch {} }
      await host.call('get');`
    const greedy = own.run(...trial(source(fill), { call: () => { asked(); return never() } }))
    await isWaiting
    expect(await own.run(...trial(source('return 1;')))).toMatchObject({ ok: false, fault: 'sandbox', reason: 'lost' })
    expect(await greedy).toMatchObject({ ok: false, fault: 'code', reason: 'too-much-memory' })
    expect(await own.run(...trial(source('return 1;')))).toMatchObject({ ok: true, value: 1 })
  })

  it('takes no notice of an answer that comes after the end', async () => {
    const { sandbox: own, started } = openEngine()
    const late: ((value: unknown) => void)[] = []
    const call = () => new Promise((resolve) => { late.push(resolve) })
    expect(await own.run(...trial(source("host.call('a'); return 1;"), { call }))).toMatchObject({ ok: true, value: 1 })
    expect(await own.run(...trial(source("await host.call('b');"), { call, limits: { timeMs: 30 } }))).toMatchObject({ ok: false, reason: 'too-slow' })
    expect(late).toHaveLength(2)
    for (const give of late) give('late')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(await own.run(...trial(source('return 2;')))).toMatchObject({ ok: true, value: 2 })
    expect(started()).toBe(1)
  })

  it('ends a run that waits for the app for too long', async () => {
    expect(await go("await host.call('get');", { call: never, limits: { timeMs: 50 } })).toMatchObject({ ok: false, fault: 'code', reason: 'too-slow' })
  })

  it('gives up on a source that never comes, and its room is free again', async () => {
    vi.useFakeTimers()
    try {
      const { sandbox: own } = openEngine()
      const [job, host] = trial(source('return 1;'))
      const stuck = Array.from({ length: 4 }, () => own.run(job, { ...host, code: never }))
      const waiting = own.run(job, host)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await waiting).toMatchObject({ ok: false, fault: 'sandbox', reason: 'busy' })
      await vi.advanceTimersByTimeAsync(8_000)
      for (const result of await Promise.all(stuck)) expect(result).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started' })
      expect(await own.run(job, host)).toMatchObject({ ok: true, value: 1 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs a crowd without an error of memory, and keeps the runs apart', async () => {
    const call = () => new Promise((resolve) => setTimeout(resolve, 5, 1))
    const results = await Promise.all(Array.from({ length: 20 }, (_, input) => go(
      "globalThis.mine = input; const big = 'x'.repeat(1_000_000); await host.call('get'); return [globalThis.mine, big.length];", { call, input })))
    expect(results.map((result) => result.ok && result.value)).toEqual(Array.from({ length: 20 }, (_, input) => [input, 1_000_000]))
  })

  it('asks for the source once, and says when it had to', async () => {
    const { sandbox: own } = openEngine()
    let asked = 0
    const [job, host] = trial(source('return 1;'))
    const counting = { ...host, code: () => { asked += 1; return host.code() } }
    expect((await own.run(job, counting)).cold).toBe(true)
    expect((await own.run(job, counting)).cold).toBe(false)
    expect(asked).toBe(1)
  })

  it('refuses a source that is too long', async () => {
    expect(await run(`${source('return 1;')}${' '.repeat(2 * MB)}`)).toMatchObject({ ok: false, fault: 'code', reason: 'too-much-text' })
  })

  it('blames nobody when the source cannot be read', async () => {
    const [job, host] = trial('')
    const result = await sandbox.run(job, { ...host, code: () => Promise.reject(new Error('no database')) })
    expect(result).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started' })
  })
})
