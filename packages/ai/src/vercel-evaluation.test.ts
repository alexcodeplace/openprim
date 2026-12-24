import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { ModelOption } from './index.js'
import { isEvaluationError, type EvaluationQuestions } from './evaluation.js'
import { makeVercelEvaluationAdapter, type VercelEvaluationOptions } from './vercel-evaluation.js'

const questions = {
  valid: { type: 'boolean', instructions: 'Is this valid?' },
  route: { type: 'choice', instructions: 'Classify the input.', criteria: { keep: 'Keep', discard: 'Discard' } },
  quality: { type: 'score', instructions: 'Assess the evidence.', criteria: ['none', 'partial', 'complete'] },
} as const satisfies EvaluationQuestions
const makeModel = (id: string): ModelOption => ({
  id, label: id, capabilities: { evaluate: { protocol: 'vercel-evaluation', semantics: 'probability-distributions-v1', primitives: ['boolean', 'choice', 'score'] } },
})
const models = [makeModel('fixture/evaluator-a'), makeModel('fixture/evaluator-b')]
const options = (): VercelEvaluationOptions => ({ apiKey: 'synthetic-credential', models })
const request = (model = models[0]!.id) => ({ model, state: { text: 'Authorized snapshot' }, questions, timeoutMs: 1_000 })
const result = (model = models[0]!.id) => ({
  model,
  answers: {
    valid: { type: 'boolean', probability: 0.7 },
    route: { type: 'choice', choice: 'keep', probabilities: { keep: 0.9, discard: 0.1 } },
    quality: { type: 'score', score: 1.7, probabilities: { '0': 0.1, '1': 0.1, '2': 0.8 } },
  },
  usage: { inputTokens: 120, outputTokens: 20 },
  providerMetadata: { gateway: { generationId: 'gen_synthetic', cost: '0.123', routing: { originalModelId: model, canonicalSlug: model } } },
})
const json = (value: unknown, init?: ResponseInit) => new Response(JSON.stringify(value), { ...init, headers: { 'content-type': 'application/json', ...init?.headers } })

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('model-independent Vercel evaluation', () => {
  it('uses one adapter and unchanged question pack for two explicitly synthetic models', async () => {
    // Protocol mapping is deterministic; runner stalls are not part of this fixture's elapsed time.
    // Independent tests below advance deadlines and prove timeout, abort and late-response rejection.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => json(result((JSON.parse(String(init?.body)) as { model: string }).model)))
    const adapter = makeVercelEvaluationAdapter(options(), fetchImpl)
    for (const model of models) {
      const response = await adapter.evaluate(request(model.id))
      expect(response.model).toBe(model.id)
      expect(response.provider).toBe('vercel')
      expect(response.answers.route.choice).toBe('keep')
      expect(response.answers.quality.score).toBe(1.7)
      expect(response.answers.quality.confidence).toBeNull()
      expect(response.usage).toEqual({ promptTokens: 120, completionTokens: 20 })
      expect(response.providerRequestId).toBe('gen_synthetic')
      expect(response).not.toHaveProperty('cost')
      expect(vi.getTimerCount()).toBe(0)
      expectTypeOf(response.answers.route.choice).toEqualTypeOf<'keep' | 'discard'>()
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    for (const [url, init] of fetchImpl.mock.calls) {
      expect(url).toBe('https://ai-gateway.vercel.sh/v1/evaluate')
      expect(init?.method).toBe('POST')
      expect(init?.redirect).toBe('manual')
      expect(JSON.parse(String(init?.body))).not.toHaveProperty('providerOptions')
      expect(JSON.parse(String(init?.body))).not.toHaveProperty('timeoutMs')
    }
  })

  it('rejects unknown models and insufficient capability before I/O', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const adapter = makeVercelEvaluationAdapter(options(), fetchImpl)
    await expect(adapter.evaluate(request('fixture/not-authorized'))).rejects.toMatchObject({ code: 'unsupported_model', submission: 'not_sent' })
    const model = makeModel(models[0]!.id)
    model.capabilities = { evaluate: { ...model.capabilities!.evaluate!, primitives: ['boolean'] } }
    await expect(makeVercelEvaluationAdapter({ ...options(), models: [model] }, fetchImpl).evaluate(request())).rejects.toMatchObject({ code: 'unsupported_capability', submission: 'not_sent' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('does not need the initial model to support another compatible model', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json(result(models[1]!.id)))
    const adapter = makeVercelEvaluationAdapter({ ...options(), models: [models[1]] }, fetchImpl)
    expect((await adapter.evaluate(request(models[1]!.id))).model).toBe(models[1]!.id)
  })

  it('isolates configuration and requests from subsequent mutation', async () => {
    const config = { apiKey: 'first-credential', models: [makeModel(models[0]!.id)] }
    let finish!: (response: Response) => void
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise(resolve => { finish = resolve }))
    const adapter = makeVercelEvaluationAdapter(config, fetchImpl)
    config.apiKey = 'changed-credential'
    config.models[0]!.id = 'changed/model'
    const req = request()
    const pending = adapter.evaluate(req)
    await Promise.resolve()
    req.state.text = 'Changed later'
    finish(json(result()))
    expect((await pending).model).toBe(models[0]!.id)
    const init = fetchImpl.mock.calls[0]![1]!
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer first-credential')
    expect(JSON.parse(String(init.body)).state).toEqual({ text: 'Authorized snapshot' })
  })

  it('supports only explicit Gateway restrictions, never arbitrary fallback options or endpoints', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json(result()))
    await makeVercelEvaluationAdapter({ ...options(), gateway: { only: ['fixture'], zeroDataRetention: true } }, fetchImpl).evaluate(request())
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body)).providerOptions).toEqual({ gateway: { only: ['fixture'], zeroDataRetention: true } })
    for (const config of [
      { ...options(), baseURL: 'https://different.invalid' },
      { ...options(), gateway: { models: ['a-fallback'] } },
      { ...options(), apiKey: 'header\ninjection' },
      { ...options(), models: [models[0], models[0]] },
      { ...options(), models: [{ ...models[0], capabilities: undefined }] },
    ]) expect(() => makeVercelEvaluationAdapter(config, fetchImpl)).toThrow()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('keeps unknown usage unknown and never imports Gateway cost into token usage', async () => {
    for (const usage of [undefined, null, { inputTokens: 4 }]) {
      const fetchImpl = vi.fn<typeof fetch>(async () => json({ ...result(), usage }))
      expect((await makeVercelEvaluationAdapter(options(), fetchImpl).evaluate(request())).usage).toBeNull()
    }
    for (const usage of [{ inputTokens: -1, outputTokens: 2 }, { inputTokens: '1', outputTokens: 2 }]) {
      const fetchImpl = vi.fn<typeof fetch>(async () => json({ ...result(), usage }))
      await expect(makeVercelEvaluationAdapter(options(), fetchImpl).evaluate(request())).rejects.toMatchObject({ code: 'invalid_response' })
    }
  })

  it('has no generation interface', () => {
    expectTypeOf(makeVercelEvaluationAdapter(options())).not.toHaveProperty('call')
  })
})

describe('provider and transport failures', () => {
  it.each([[401, 'auth', false], [403, 'auth', false], [402, 'quota', false], [429, 'rate_limit', true], [529, 'transient', true], [422, 'http', false]] as const)(
    'normalizes HTTP %s without another inference request', async (status, code, retryable) => {
      const fetchImpl = vi.fn<typeof fetch>(async () => new Response('private provider diagnostic', { status, headers: { 'retry-after': '2' } }))
      try { await makeVercelEvaluationAdapter(options(), fetchImpl).evaluate(request()); throw new Error('Expected failure') }
      catch (error) {
        expect(isEvaluationError(error)).toBe(true)
        expect(error).toMatchObject({ code, retryable, httpStatus: status, retryAfterMs: 2_000, submission: 'responded' })
        expect(String(error)).not.toContain('private provider diagnostic')
        expect(JSON.stringify(error)).not.toContain('synthetic-credential')
      }
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    },
  )

  it('sanitizes network errors and marks uncertain submission', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error('private transport diagnostic') })
    await expect(makeVercelEvaluationAdapter(options(), fetchImpl).evaluate(request())).rejects.toMatchObject({ code: 'network', submission: 'possibly_sent' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('rejects wrong response identities, observed model attempts and fallback headers', async () => {
    const model = models[0]!.id
    const cases = [
      json(result('fixture/wrong-model')),
      json({ ...result(), providerMetadata: { gateway: { routing: { originalModelId: 'wrong' } } } }),
      json({ ...result(), providerMetadata: { gateway: { routing: { modelAttempts: [{ canonicalSlug: model }, { canonicalSlug: model }] } } } }),
      json({ ...result(), providerMetadata: { gateway: { routing: { modelAttempts: [{ canonicalSlug: model, triggeredBy: [{ question: 'valid' }] }] } } } }),
      json(result(), { headers: { 'x-ai-gateway-evaluation-fallback-triggered': 'true' } }),
    ]
    for (const response of cases) {
      const fetchImpl = vi.fn<typeof fetch>(async () => response)
      await expect(makeVercelEvaluationAdapter(options(), fetchImpl).evaluate(request())).rejects.toMatchObject({ submission: 'responded' })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    }
  })

  it('rejects duplicate keys, partial results, oversized bodies and invalid UTF-8', async () => {
    const responses = [
      new Response('{"model":"fixture/evaluator-a","model":"fixture/evaluator-b"}'),
      json({ ...result(), answers: { valid: { type: 'boolean', probability: 0.9 } } }),
      new Response(new Uint8Array([0xff, 0xfe])),
      new Response('x'.repeat(2_000)),
    ]
    for (const response of responses) {
      const fetchImpl = vi.fn<typeof fetch>(async () => response)
      await expect(makeVercelEvaluationAdapter({ ...options(), limits: { maxResponseBytes: 1_024 } }, fetchImpl).evaluate(request())).rejects.toMatchObject({ code: 'invalid_response' })
    }
  })

  it('does not dispatch pre-cancelled work', async () => {
    const controller = new AbortController(); controller.abort('private cancellation reason')
    const fetchImpl = vi.fn<typeof fetch>()
    await expect(makeVercelEvaluationAdapter(options(), fetchImpl).evaluate({ ...request(), signal: controller.signal })).rejects.toMatchObject({ code: 'aborted', submission: 'not_sent' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('aborts a non-cooperative fetch on deadline and releases timers', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    const fetchImpl = vi.fn<typeof fetch>((_url, init) => { signal = init?.signal as AbortSignal; return new Promise(() => undefined) })
    const pending = makeVercelEvaluationAdapter(options(), fetchImpl).evaluate({ ...request(), timeoutMs: 25 })
    const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout', submission: 'possibly_sent' })
    await vi.advanceTimersByTimeAsync(26)
    await assertion
    expect(signal?.aborted).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('covers a stalled response body with the same deadline and cancels its reader', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('{')) }, cancel })
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(stream))
    const pending = makeVercelEvaluationAdapter(options(), fetchImpl).evaluate({ ...request(), timeoutMs: 25 })
    const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout', submission: 'responded' })
    await vi.advanceTimersByTimeAsync(26)
    await assertion
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('responds to caller cancellation without retaining its private reason or listeners', async () => {
    const controller = new AbortController()
    const removed = vi.spyOn(controller.signal, 'removeEventListener')
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise(() => undefined))
    const pending = makeVercelEvaluationAdapter(options(), fetchImpl).evaluate({ ...request(), signal: controller.signal })
    const assertion = expect(pending).rejects.toMatchObject({ code: 'aborted' })
    await Promise.resolve()
    controller.abort('private cancellation reason')
    await assertion
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})


it('cancels an oversized declared body before consuming it', async () => {
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({ cancel })
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(body, { headers: { 'content-length': '2048' } }))
  await expect(makeVercelEvaluationAdapter({ ...options(), limits: { maxResponseBytes: 1024 } }, fetchImpl).evaluate(request())).rejects.toMatchObject({ code: 'invalid_response' })
  expect(cancel).toHaveBeenCalledTimes(1)
})

it('rejects inherited adapter configuration', () => {
  expect(() => makeVercelEvaluationAdapter(Object.create(options()))).toThrow()
})

it('rejects a late completion even when the deadline timer has not run', async () => {
  vi.useFakeTimers()
  let clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  const fetchImpl = vi.fn<typeof fetch>(async () => { clock = 25; return json(result()) })
  await expect(makeVercelEvaluationAdapter(options(), fetchImpl).evaluate({ ...request(), timeoutMs: 10 })).rejects.toMatchObject({ code: 'timeout', submission: 'responded' })
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})


it('cancels a response that arrives after a non-cooperative fetch was aborted', async () => {
  const controller = new AbortController()
  let finish!: (response: Response) => void
  const fetchImpl = vi.fn<typeof fetch>(() => new Promise(resolve => { finish = resolve }))
  const cancel = vi.fn()
  const pending = makeVercelEvaluationAdapter(options(), fetchImpl).evaluate({ ...request(), signal: controller.signal })
  const assertion = expect(pending).rejects.toMatchObject({ code: 'aborted', submission: 'possibly_sent' })
  await Promise.resolve()
  controller.abort()
  await assertion
  finish(new Response(new ReadableStream<Uint8Array>({ cancel })))
  await Promise.resolve()
  await Promise.resolve()
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})


it.each([301, 302, 303, 307, 308])('refuses HTTP %s redirects without replay, body consumption or secret leakage', async status => {
  const cancel = vi.fn()
  const response = new Response(new ReadableStream<Uint8Array>({ cancel }), {
    status, headers: { Location: 'https://untrusted.invalid/private-redirect-target' },
  })
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe('https://ai-gateway.vercel.sh/v1/evaluate')
    expect(init?.redirect).toBe('manual')
    return response
  })
  const pending = makeVercelEvaluationAdapter(options(), transport).evaluate(request())
  await expect(pending).rejects.toMatchObject({ code: 'http', submission: 'responded', httpStatus: status, retryable: false, provider: 'vercel' })
  try { await pending } catch (error) {
    expect(JSON.stringify(error)).not.toContain('synthetic-credential')
    expect(JSON.stringify(error)).not.toContain('private-redirect-target')
  }
  expect(transport).toHaveBeenCalledTimes(1)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(response.body?.locked).toBe(false)
})
