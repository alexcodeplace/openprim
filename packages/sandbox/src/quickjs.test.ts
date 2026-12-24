import { describe, expect, it } from 'vitest'
import { loadModule, openEngine } from '../tests/open-engine.js'
import { never, source, trial } from '../tests/trial.js'
import { quickJsEngine } from './quickjs.js'

describe('quickJsEngine', () => {
  it('gives each place an engine of its own', async () => {
    const { sandbox, started } = openEngine()
    const run = (place: string) => sandbox.run(...trial(source('return 1;'), { place }))
    await run('a')
    await run('a')
    expect(started()).toBe(1)
    await run('b')
    expect(started()).toBe(2)
  })

  it('does not give the source of one place to another', async () => {
    const { sandbox } = openEngine()
    const run = (place: string, value: number) => sandbox.run(...trial(source(`return ${value};`), { place, digest: 'same' }))
    expect(await run('a', 1)).toMatchObject({ ok: true, value: 1 })
    expect(await run('b', 2)).toMatchObject({ ok: true, value: 2 })
  })

  it('goes on in one place when another ran out of memory', async () => {
    const { sandbox, started } = openEngine()
    const run = (place: string, body: string) => sandbox.run(...trial(source(body), { place }))
    await run('good', 'return 1;')
    expect(await run('bad', "let text = 'tide'; for (;;) text = text.repeat(2);")).toMatchObject({ ok: false, reason: 'too-much-memory' })
    expect(await run('good', 'return 1;')).toMatchObject({ ok: true, cold: true })
    expect(started()).toBe(2)
  })

  it('lets go of the places that nobody used for the longest time, and of none that is busy', async () => {
    const { sandbox, started } = openEngine()
    const run = (place: string) => sandbox.run(...trial(source('return 1;'), { place }))
    let asked = () => {}
    let give = (_value: unknown) => {}
    const isWaiting = new Promise<void>((resolve) => { asked = resolve })
    const busy = sandbox.run(...trial(source("return await host.call('get');"), {
      place: 'busy',
      limits: { timeMs: 50_000 },
      call: () => {
        asked()
        return new Promise((resolve) => { give = resolve })
      },
    }))
    await isWaiting
    for (let n = 1; n <= 8; n += 1) await run(`place-${n}`)
    expect(started()).toBe(9)
    await run('place-8')
    await run('busy')
    expect(started()).toBe(9)
    await run('place-1')
    expect(started()).toBe(10)
    give(7)
    expect(await busy).toMatchObject({ ok: true, value: 7 })
  })

  it('has only so many places at once', async () => {
    const sandbox = quickJsEngine({ loadModule, maxPlaces: 1 })
    const waiting = sandbox.run(...trial(source("await host.call('get');"), { place: 'a', call: never, limits: { timeMs: 3_000 } }))
    expect(await sandbox.run(...trial(source('return 1;'), { place: 'b' }))).toMatchObject({ ok: false, fault: 'sandbox', reason: 'busy' })
    expect(await waiting).toMatchObject({ ok: false, reason: 'too-slow' })
    expect(await sandbox.run(...trial(source('return 1;'), { place: 'b' }))).toMatchObject({ ok: true, value: 1 })
  })

  it('says so when the engine cannot be loaded, and tries again', async () => {
    let isThere = false
    const sandbox = quickJsEngine({ loadModule: () => (isThere ? loadModule() : Promise.reject(new Error('no file'))) })
    expect(await sandbox.run(...trial(source('return 1;')))).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started', message: expect.stringContaining('no file') })
    isThere = true
    expect(await sandbox.run(...trial(source('return 1;')))).toMatchObject({ ok: true, value: 1 })
  })
})
