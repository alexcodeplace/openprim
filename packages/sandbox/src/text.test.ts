import { describe, expect, it } from 'vitest'
import { LIMITS, MB, trial } from '../tests/trial.js'
import { SandboxCallError, type SandboxHost, type SandboxLimits } from './index.js'
import { textRunner, type RunText, type TextJob } from './text.js'

/** What the code gets for this request, as the engine sees it. */
async function ask(request: string, call: SandboxHost['call']): Promise<unknown> {
  let given = ''
  const run: RunText = async (_job, host) => {
    given = await host.call(request)
    return { ok: true, json: '{"value":1}', log: [], cold: false }
  }
  await textRunner(run).run(...trial('', { call }))
  return JSON.parse(given)
}
const request = JSON.stringify({ method: 'get', args: ['a', 1] })
const unavailable = { error: { code: 'unavailable', message: 'The app could not do this.' } }

describe('a request of the code', () => {
  it('reaches the app with its arguments', async () => {
    expect(await ask(request, async (...asked) => asked)).toEqual({ value: ['get', ['a', 1]] })
  })

  it('gets an error that is meant for it, with its code and message', async () => {
    expect(await ask(request, () => Promise.reject(new SandboxCallError('not-allowed', 'You may not read this.'))))
      .toEqual({ error: { code: 'not-allowed', message: 'You may not read this.' } })
  })

  it('knows such an error by its tag, because an app can have two copies of the package', async () => {
    const other = Object.assign(new Error('Not now.'), { _tag: 'SandboxCallError', code: 'later' })
    expect(await ask(request, () => Promise.reject(other))).toEqual({ error: { code: 'later', message: 'Not now.' } })
  })

  it.each([
    ['an error', new Error('password of the database: hunter2')],
    ['an error with a code', Object.assign(new Error('connect ECONNREFUSED 10.0.0.7'), { code: 'ECONNREFUSED' })],
    ['something that only looks like the right error', { _tag: 'SandboxCallError', code: 'x', message: 'hunter2' }],
    ['a text', 'hunter2'],
  ])('learns nothing from %s of the app', async (_what, error) => {
    expect(await ask(request, () => Promise.reject(error))).toEqual(unavailable)
    expect(await ask(request, () => { throw error })).toEqual(unavailable)
  })

  it.each(['', '{', 'null', '5', '[]', '{}', '{"method":1,"args":[]}', '{"method":"get"}', '{"method":"get","args":{"length":1}}'])(
    'never reaches the app when it is broken: %s', async (broken) => {
      let asked = 0
      expect(await ask(broken, async () => { asked += 1 })).toEqual(unavailable)
      expect(asked).toBe(0)
    })

  it('hears that an answer is too long, or that it is no JSON', async () => {
    expect(await ask(request, async () => 'x'.repeat(2 * MB))).toMatchObject({ error: { code: 'too-much-text' } })
    expect(await ask(request, () => Promise.reject(new SandboxCallError('x', 'x'.repeat(2 * MB))))).toMatchObject({ error: { code: 'too-much-text' } })
    expect(await ask(request, async () => 1n)).toEqual(unavailable)
  })
})

describe('a job', () => {
  const seen: TextJob[] = []
  const sandbox = textRunner(async (job) => {
    seen.push(job)
    return { ok: true, json: '{"value":1}', log: [], cold: false }
  }, '(host) => host')

  it('travels as text', async () => {
    const [job, host] = trial('', { name: 'go', input: { a: 'x\0y' } })
    expect(await sandbox.run(job, host)).toEqual({ ok: true, value: 1, log: [], cold: false })
    expect(seen.at(-1)).toEqual({ place: job.place, digest: job.digest, limits: LIMITS, prelude: '(host) => host', task: JSON.stringify({ name: 'go', input: { a: 'x\0y' } }) })
  })

  it.each<[Partial<Record<keyof SandboxLimits, unknown>>]>([
    [{ steps: 0 }], [{ steps: Number.NaN }], [{ steps: Infinity }], [{ steps: '100' }],
    [{ memoryBytes: 0 }], [{ memoryBytes: -1 }], [{ memoryBytes: 32 * MB + 1 }], [{ memoryBytes: Number.NaN }],
    [{ calls: -1 }], [{ calls: undefined }],
    [{ timeMs: 0 }], [{ timeMs: Infinity }], [{ timeMs: 2 ** 31 }],
  ])('with the limits %o never starts', async (limits) => {
    const before = seen.length
    const [job, host] = trial('')
    expect(await sandbox.run({ ...job, limits: { ...LIMITS, ...limits } as SandboxLimits }, host)).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started' })
    expect(seen).toHaveLength(before)
  })

  it('needs a place, a digest and an input that is JSON', async () => {
    const before = seen.length
    const loop: { self?: unknown } = {}
    loop.self = loop
    for (const wrong of [{ place: '' }, { digest: '' }, { input: 1n }, { input: loop }, { input: 'x'.repeat(2 * MB) }]) {
      const [job, host] = trial('', wrong)
      expect(await sandbox.run(job, host)).toMatchObject({ ok: false, fault: 'sandbox', reason: 'not-started', log: [], cold: false })
    }
    expect(seen).toHaveLength(before)
  })
})

describe('a runner', () => {
  it('never throws, and says nothing about why', async () => {
    const broken = textRunner(() => Promise.reject(new Error('secret address')))
    const result = await broken.run(...trial(''))
    expect(result).toMatchObject({ ok: false, fault: 'sandbox', reason: 'lost' })
    expect(JSON.stringify(result)).not.toContain('secret')
  })

  it('cuts a source that is too long before it travels', async () => {
    let length = 0
    const measuring = textRunner(async (_job, host) => {
      length = (await host.code()).length
      return { ok: true, json: '{"value":1}', log: [], cold: false }
    })
    await measuring.run(...trial('x'.repeat(5 * MB)))
    expect(length).toBe(2 * MB + 1)
  })
})
