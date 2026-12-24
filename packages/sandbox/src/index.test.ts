import { describe, expect, it } from 'vitest'
import { openEngine } from '../tests/open-engine.js'
import { source, trial } from '../tests/trial.js'
import { listFunctions, SandboxCallError, type SandboxRunner } from './index.js'

const { sandbox } = openEngine()
const list = (code: string) => listFunctions(sandbox, { place: 'shop-1 check', digest: code, code })

describe('SandboxCallError', () => {
  it('tells the code what is wrong', async () => {
    const error = new SandboxCallError('not-allowed', 'You may not read this.')
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ _tag: 'SandboxCallError', name: 'SandboxCallError', code: 'not-allowed', message: 'You may not read this.' })
    const body = "try { await host.call('get'); } catch (error) { return [error.name, error.code, error.message]; }"
    expect(await sandbox.run(...trial(source(body), { call: () => Promise.reject(error) })))
      .toMatchObject({ ok: true, value: ['SandboxCallError', 'not-allowed', 'You may not read this.'] })
  })

  it('is the only one whose text reaches the code', async () => {
    const body = "try { await host.call('get'); } catch (error) { return [error.code, error.message, String(error.stack)]; }"
    const result = await sandbox.run(...trial(source(body), { call: () => Promise.reject(new Error('password hunter2')) }))
    expect(result).toMatchObject({ ok: true, value: ['unavailable', 'The app could not do this.', expect.any(String)] })
    expect(JSON.stringify(result)).not.toContain('hunter2')
  })
})

describe('listFunctions', () => {
  it('gives the names of the functions and calls none', async () => {
    const code = "const boom = () => { throw new Error('called'); }; export default { boom, async 'post.saved'() { boom(); }, title: 'Shop' };"
    expect(await list(code)).toMatchObject({ ok: true, value: ['boom', 'post.saved'] })
  })

  it.each([
    ['cannot be read', 'export default {', 'threw'],
    ['exports nothing', 'const a = 1;', 'no-function'],
    ['never ends', 'for (;;) {} export default {};', 'too-many-steps'],
  ])('says why code that %s has none', async (_case, code, reason) => {
    expect(await list(code)).toMatchObject({ ok: false, fault: 'code', reason })
  })

  it('answers nothing that is asked while the code loads', async () => {
    const { sandbox: asking } = openEngine("(host) => { globalThis.refusal = host.call('get').catch((error) => error.code); return host; }")
    const code = 'const name = await refusal; export default { [name]() {} };'
    expect(await listFunctions(asking, { place: 'shop-1 check', digest: 'asks', code })).toMatchObject({ ok: true, value: ['only-loading'] })
  })

  it.each([['no list', '5'], ['a list of other things', '["a", 1]'], ['nothing', 'null']])('does not believe code that gives %s', async (_what, json) => {
    const lying: SandboxRunner = { run: async () => ({ ok: true, value: JSON.parse(json) as unknown, log: ['x'], cold: true }) }
    expect(await listFunctions(lying, { place: 'a', digest: 'b', code: '' })).toEqual({
      ok: false, fault: 'code', reason: 'bad-answer', message: expect.any(String), log: ['x'], cold: true,
    })
  })
})
