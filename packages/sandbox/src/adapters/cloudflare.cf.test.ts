/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { never, source, trial, type Trial } from '../../tests/trial.js'
import { objectSandbox } from './cloudflare.js'

const sandbox = objectSandbox(env.SANDBOX)
const go = (body: string, options?: Trial) => sandbox.run(...trial(source(body), options))

describe('the Durable Object', () => {
  it('runs code, and the app answers it', async () => {
    const asked: unknown[] = []
    const call = async (method: string, args: readonly unknown[]) => asked.push([method, ...args])
    expect(await go("host.log('hello'); return [input, await host.call('get', 'a'), await host.call('get', 'b')];", { input: 7, call, place: 'new' }))
      .toEqual({ ok: true, value: [7, 1, 2], log: ['hello'], cold: true })
    expect(asked).toEqual([['get', 'a'], ['get', 'b']])
  })

  it('stops code that never ends, and goes on', async () => {
    expect(await go('for (;;) {}')).toMatchObject({ ok: false, fault: 'code', reason: 'too-many-steps' })
    expect(await go('const again = async () => {}; for (;;) again();')).toMatchObject({ ok: false, fault: 'code', reason: 'too-many-steps' })
    expect(await go("await host.call('get');", { call: never, limits: { timeMs: 200 } })).toMatchObject({ ok: false, fault: 'code', reason: 'too-slow' })
    expect(await go("let text = 'tide'; for (;;) text = text.repeat(2);")).toMatchObject({ ok: false, fault: 'code', reason: 'too-much-memory' })
    expect(await go('return 1;')).toMatchObject({ ok: true, value: 1 })
  })

  it('gives the code nothing of the Worker', async () => {
    expect(await go("return [typeof fetch, typeof caches, typeof (() => {}).constructor('return globalThis.fetch')()];"))
      .toMatchObject({ ok: true, value: ['undefined', 'undefined', 'undefined'] })
  })

  it('tells the code nothing about an error of the app', async () => {
    const result = await go("try { await host.call('get'); } catch (error) { return [error.code, error.message]; }", { call: () => Promise.reject(new Error('password hunter2')) })
    expect(result).toMatchObject({ ok: true, value: ['unavailable', 'The app could not do this.'] })
  })

  it('answers no request from outside', async () => {
    const object = env.SANDBOX.get(env.SANDBOX.idFromName('shop-1 trial'))
    await expect((async () => object.fetch('https://sandbox.test/'))()).rejects.toThrow()
  })
})
