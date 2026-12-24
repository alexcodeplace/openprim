import { AsyncLocalStorage } from 'node:async_hooks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIMITS, never, trial } from '../../tests/trial.js'
import type { SandboxHost } from '../index.js'
import type { RunText, TextHost, TextResult } from '../text.js'
import { objectSandbox, type SandboxNamespace } from './object-sandbox.js'

const answered: TextResult = { ok: true, json: '{"value":1}', log: [], cold: false }
const namespaceOf = (run: RunText): SandboxNamespace<string> => ({ idFromName: (name) => name, get: () => ({ run }) })
/** An app whose object does this. */
const ask = (run: RunText, app: Partial<SandboxHost> = {}) => {
  const [job, host] = trial('code')
  return objectSandbox(namespaceOf(run)).run(job, { ...host, ...app })
}
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

describe('objectSandbox', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  // Objects can share a thread, so the code of another place may be what is busy.
  it('gives up on an object that stays silent, and blames nobody', async () => {
    const result = ask(never)
    await vi.advanceTimersByTimeAsync(LIMITS.timeMs + 5_000)
    expect(await result).toMatchObject({ ok: false, fault: 'sandbox', reason: 'lost' })
  })

  it('lets nothing reach the app after it gave up', async () => {
    const reached: string[] = []
    let late: TextHost | undefined
    const result = ask((_job, host) => { late = host; return never() }, {
      code: async () => { reached.push('code'); return 'code' },
      call: async (method) => { reached.push(method) },
    })
    await late?.call('{"method":"before","args":[]}')
    await vi.advanceTimersByTimeAsync(LIMITS.timeMs + 5_000)
    expect(await result).toMatchObject({ ok: false, reason: 'lost' })
    await expect(late?.code()).rejects.toThrow()
    await expect(late?.call('{"method":"after","args":[]}')).rejects.toThrow()
    expect(reached).toEqual(['before'])
  })

  it('blames nobody when the app does not hand over the source, and gives the code its time after that', async () => {
    const run: RunText = async (_job, host) => {
      await host.code()
      await wait(LIMITS.timeMs)
      return answered
    }
    const lost = ask(run, { code: never })
    await vi.advanceTimersByTimeAsync(LIMITS.timeMs + 5_000)
    expect(await lost).toMatchObject({ ok: false, fault: 'sandbox', reason: 'lost' })

    const slow = ask(run, { code: async () => { await wait(LIMITS.timeMs + 3_000); return 'code' } })
    await vi.advanceTimersByTimeAsync(2 * LIMITS.timeMs + 3_000)
    expect(await slow).toMatchObject({ ok: true, value: 1 })
  })

  it.each([
    ['Durable Object exceeded its CPU time limit and was reset.', { fault: 'code', reason: 'ended-by-host' }],
    ['Durable Object reset because its code was updated.', { fault: 'sandbox', reason: 'lost' }],
  ])('tells the fault of the code from an accident: %s', async (message, expected) => {
    expect(await ask(() => Promise.reject(new Error(message)))).toMatchObject({ ok: false, ...expected })
  })

  it('leaves no timer behind', async () => {
    expect(await ask(async (_job, host) => { await host.code(); return answered })).toMatchObject({ ok: true, value: 1 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('has an object for each place, and passes the prelude on', async () => {
    const seen: unknown[] = []
    const namespace: SandboxNamespace<string> = {
      idFromName: (name) => `id of ${name}`,
      get: (id) => ({ run: async ({ prelude }) => { seen.push([id, prelude]); return answered } }),
    }
    for (const place of ['shop-1 a', 'shop-2 a']) await objectSandbox(namespace, { prelude: '(host) => host' }).run(...trial('', { place }))
    expect(seen).toEqual([['id of shop-1 a', '(host) => host'], ['id of shop-2 a', '(host) => host']])
  })

  it('answers in the request that started the run, however late the object asks', async () => {
    const requests = new AsyncLocalStorage<string>()
    const seen: (string | undefined)[] = []
    const app: Partial<SandboxHost> = {
      code: async () => { await Promise.resolve(); seen.push(requests.getStore()); return 'code' },
      call: async () => { await Promise.resolve(); seen.push(requests.getStore()) },
    }
    const open: { readonly host: TextHost; readonly finish: (result: TextResult) => void }[] = []
    const run: RunText = (_job, host) => new Promise((resolve) => { open.push({ host, finish: resolve }) })
    const results = ['first', 'second'].map((name) => requests.run(name, () => ask(run, app)))
    expect(open).toHaveLength(2)
    for (const { host, finish } of open) {
      await host.code()
      await host.call('{"method":"get","args":[]}')
      finish(answered)
    }
    await Promise.all(results)
    expect(seen).toEqual(['first', 'first', 'second', 'second'])
  })

  it('says so when the binding is missing', async () => {
    const missing = undefined as unknown as SandboxNamespace
    expect(await objectSandbox(missing).run(...trial(''))).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started' })
  })
})
