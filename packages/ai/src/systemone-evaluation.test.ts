import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { ModelOption } from './index.js'
import { type EvaluationQuestions, type EvaluationContent } from './evaluation.js'
import { makeSystemOneEvaluationAdapter, type SystemOneEvaluationOptions } from './systemone-evaluation.js'

const questions = {
  match: { type: 'boolean', instructions: 'Does the evidence match?', criteria: { true: 'Matches', false: 'Does not match' } },
  route: { type: 'choice', instructions: 'Select a queue', criteria: { first: 'First queue', second: 'Second queue' } },
  rating: { type: 'score', instructions: 'Rate the support', criteria: ['Absent', 'Partial', 'Complete'] },
} as const satisfies EvaluationQuestions
const model = (id = 'fixture/classifier-one'): ModelOption => ({ id, label: id,
  capabilities: { generate: false, evaluate: { protocol: 'systemone-evaluation', semantics: 'probability-distributions-v1', primitives: ['boolean','choice','score'] } } })
const options = (): SystemOneEvaluationOptions => ({ provider: 'fixture-provider', endpoint: 'https://native.example/v1/systemone', apiKey: 'synthetic-private-key', models: [model(),model('fixture/classifier-two')], userAgent: 'Synthetic-Application/1.0' })
const request = (id = model().id) => ({ model: id, state: { text: 'Original authorized input' }, questions, timeoutMs: 5_000, requestId: 'synthetic-correlation' })
const result = (id = model().id) => ({ model: id, id: 'native_request_1', answers: {
  match: { type: 'noul', noul: 0.95 },
  route: { type: 'choice', choice: 'first', probabilities: { first: 0.9, second: 0.1 }, confidence: 0.7 },
  rating: { type: 'score', score: 1.7, probabilities: { '0': 0.1, '1': 0.1, '2': 0.8 }, legend: { '0': 'Absent', '1': 'Partial', '2': 'Complete' } },
}, usage: { input_tokens: 433, output_tokens: 66 } })
const json = (value: unknown, init?: ResponseInit) => Response.json(value, init)
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('native evaluation as one reusable protocol', () => {
  it('round-trips all primitives for two compatible models and two independently configured hosts', async () => {
    for (const provider of ['fixture-provider', 'other-provider']) {
      const fetcher = vi.fn<typeof fetch>(async (_url, init) => json(result(JSON.parse(String(init?.body)).model)))
      const adapter = makeSystemOneEvaluationAdapter({ ...options(), provider }, fetcher)
      for (const id of ['fixture/classifier-one','fixture/classifier-two']) {
        const response = await adapter.evaluate(request(id))
        expect(response.provider).toBe(provider)
        expect(response.model).toBe(id)
        expect(response.answers.match).toEqual({ type: 'boolean', probability: 0.95 })
        expect(response.answers.route.confidence).toBe(0.7)
        expectTypeOf(response.answers.route.choice).toEqualTypeOf<'first'|'second'>()
        expect(response.answers.rating).toEqual({ type: 'score', score: 1.7, probabilities: {'0':0.1,'1':0.1,'2':0.8}, confidence: null })
        expect(response.usage).toEqual({ promptTokens: 433, completionTokens: 66 })
        expect(response.usage).not.toHaveProperty('cost')
        expect(response.providerRequestId).toBe('native_request_1')
      }
      expect(fetcher).toHaveBeenCalledTimes(2)
      for (const [url, init] of fetcher.mock.calls) {
        expect(url).toBe(options().endpoint)
        expect(init).toMatchObject({ method: 'POST', redirect: 'manual' })
        const wire = JSON.parse(String(init?.body))
        expect(wire.questions.match).toEqual({ ...questions.match, type: 'noul' })
        expect(wire.questions.route).toEqual(questions.route)
        expect(wire.questions.rating).toEqual(questions.rating)
        expect(wire).not.toHaveProperty('timeoutMs')
        expect(wire).not.toHaveProperty('requestId')
        expect(wire).not.toHaveProperty('messages')
        expect(new Headers(init?.headers).get('user-agent')).toBe('Synthetic-Application/1.0')
      }
    }
  })

  it('has no generation interface', () => {
    expectTypeOf(makeSystemOneEvaluationAdapter(options())).not.toHaveProperty('call')
  })

  it('refuses any unlisted model before I/O, including a similarly named paid model', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const configured = { ...options(), models: [model('fixture/free-model')] }
    const adapter = makeSystemOneEvaluationAdapter(configured,fetcher)
    await expect(adapter.evaluate(request('fixture/paid-model'))).rejects.toMatchObject({ code:'unsupported_model',submission:'not_sent' })
    await expect(adapter.evaluate(request('fixture/free-model-extra'))).rejects.toMatchObject({ code:'unsupported_model' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('isolates source and credentials before asynchronous execution', async () => {
    const config = options(), input = request()
    let release!: (response: Response) => void
    const fetcher = vi.fn<typeof fetch>(() => new Promise(resolve => { release = resolve }))
    const adapter = makeSystemOneEvaluationAdapter(config,fetcher)
    config.apiKey = 'changed-private-key'; config.endpoint = 'https://different.example/v1/systemone'
    const promise = adapter.evaluate(input)
    input.state.text = 'Changed input'
    await Promise.resolve()
    release(json(result()))
    await promise
    const [url,init] = fetcher.mock.calls[0]!
    expect(url).toBe('https://native.example/v1/systemone')
    expect(JSON.parse(String(init?.body)).state.text).toBe('Original authorized input')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-private-key')
  })

  it.each([
    'http://native.example/v1/systemone', 'https://token@native.example/v1/systemone',
    'https://native.example/v1/systemone?secret=x', 'https://native.example/v1/systemone#x',
    'https://native.example/v1/chat/completions', 'https://native.example/a/../v1/systemone',
    'https://native.example/%61/v1/systemone', 'https://native.example//v1/systemone',
  ])('rejects unsafe or wrong-protocol endpoint %s before any request', endpoint => {
    expect(() => makeSystemOneEvaluationAdapter({ ...options(),endpoint })).toThrow()
  })

  it('rejects invalid own-data configuration without executing getters', () => {
    const getter = vi.fn(() => 'secret')
    const accessor = { ...options() }; Object.defineProperty(accessor,'apiKey',{ enumerable:true,get:getter })
    for (const input of [accessor,Object.create(options()),{...options(),fallback:'other'},
      {...options(),userAgent:'line\r\ninjection'}, {...options(),apiKey:'line\nbreak'}, {...options(),models:[model(),model()]},
      {...options(),models:[{...model(),capabilities:{evaluate:{...model().capabilities!.evaluate!,protocol:'vercel-evaluation'}}}]}]) {
      expect(() => makeSystemOneEvaluationAdapter(input)).toThrow()
    }
    expect(getter).not.toHaveBeenCalled()
  })

  it('rejects insufficient capabilities and oversize requests without I/O', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const single = {...model(),capabilities:{evaluate:{...model().capabilities!.evaluate!,primitives:['boolean']}}}
    await expect(makeSystemOneEvaluationAdapter({...options(),models:[single]},fetcher).evaluate(request())).rejects.toMatchObject({code:'unsupported_capability'})
    await expect(makeSystemOneEvaluationAdapter({...options(),limits:{maxRequestBytes:30}},fetcher).evaluate(request())).rejects.toMatchObject({code:'invalid_request'})
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('strict native answer interpretation', () => {
  it.each([
    { model:'wrong-model' },
    { answers:{...result().answers,match:{type:'boolean',probability:0.95}} },
    { answers:{...result().answers,match:{type:'noul',noul:2}} },
    { answers:{...result().answers,match:{type:'noul',probability:0.95}} },
    { answers:{...result().answers,route:{type:'choice',choice:'first',probabilities:{first:0.6,second:0.1}}} },
    { answers:{...result().answers,rating:{...result().answers.rating,score:2}} },
    { answers:{...result().answers,rating:{...result().answers.rating,legend:{'0':'Absent','1':'Changed rubric','2':'Complete'}}} },
    { answers:{...result().answers,rating:{...result().answers.rating,legend:{'0':'Absent'}}} },
    { answers:{match:result().answers.match} },
  ])('rejects incompatible response %# without repairing it', async replacement => {
    const fetcher = vi.fn<typeof fetch>(async () => json({...result(),...replacement}))
    await expect(makeSystemOneEvaluationAdapter(options(),fetcher).evaluate(request())).rejects.toMatchObject({submission:'responded'})
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('does not synthesize absent usage, confidence or unsafe request identifiers', async () => {
    for (const usage of [undefined,null,{input_tokens:433}]) {
      const response = result(); delete (response.answers.rating as {legend?:unknown}).legend
      const fetcher = vi.fn<typeof fetch>(async () => json({...response,usage,id:'private\nunsafe'}))
      const parsed = await makeSystemOneEvaluationAdapter(options(),fetcher).evaluate(request())
      expect(parsed.usage).toBeNull(); expect(parsed.answers.rating.confidence).toBeNull(); expect(parsed.providerRequestId).toBeNull()
    }
  })

  it.each([{input_tokens:-1,output_tokens:0},{input_tokens:'1',output_tokens:1}])('refuses malformed token usage %j', async usage => {
    const fetcher = vi.fn<typeof fetch>(async () => json({...result(),usage}))
    await expect(makeSystemOneEvaluationAdapter(options(),fetcher).evaluate(request())).rejects.toMatchObject({code:'invalid_response'})
  })

  it('rejects duplicate keys, invalid UTF-8 and oversized native responses', async () => {
    for (const response of [new Response('{"model":"first","model":"second"}'),new Response(new Uint8Array([255,254])),new Response('x'.repeat(2048))]) {
      const fetcher = vi.fn<typeof fetch>(async () => response)
      await expect(makeSystemOneEvaluationAdapter({...options(),limits:{maxResponseBytes:1024}},fetcher).evaluate(request())).rejects.toMatchObject({code:'invalid_response'})
    }
  })
})

describe('one-attempt failure and cancellation', () => {
  it.each([[401,'auth',false],[403,'auth',false],[402,'quota',false],[429,'rate_limit',true],[529,'transient',true],[422,'http',false]] as const)
  ('normalizes HTTP%s without retry or leaking private diagnostics',async (status,code,retryable) => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('private provider detail',{status,headers:{'retry-after':'60'}}))
    const pending = makeSystemOneEvaluationAdapter(options(),fetcher).evaluate(request())
    await expect(pending).rejects.toMatchObject({code,retryable,submission:'responded',httpStatus:status,retryAfterMs:60000,provider:'fixture-provider'})
    try { await pending } catch (error) { expect(String(error)).not.toContain('private provider detail'); expect(JSON.stringify(error)).not.toContain('synthetic-private-key') }
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('never dispatches a pre-cancelled request',async () => {
    const abort = new AbortController(); abort.abort('private reason')
    const fetcher = vi.fn<typeof fetch>()
    await expect(makeSystemOneEvaluationAdapter(options(),fetcher).evaluate({...request(),signal:abort.signal})).rejects.toMatchObject({code:'aborted',submission:'not_sent'})
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('marks failed transport as an unknown submission with no second call',async () => {
    const fetcher = vi.fn<typeof fetch>(async () => { throw new Error('private network message') })
    await expect(makeSystemOneEvaluationAdapter(options(),fetcher).evaluate(request())).rejects.toMatchObject({code:'network',submission:'possibly_sent'})
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('aborts stalled bodies on deadline and releases readers/timers',async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new TextEncoder().encode('{'))},cancel})
    const fetcher = vi.fn<typeof fetch>(async () => new Response(body))
    const pending = makeSystemOneEvaluationAdapter(options(),fetcher).evaluate({...request(),timeoutMs:25})
    const rejected = expect(pending).rejects.toMatchObject({code:'timeout',submission:'responded'})
    await vi.advanceTimersByTimeAsync(26); await rejected
    expect(cancel).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a body delivered after cancellation without accepting a late result',async () => {
    const abort = new AbortController(); let release!: (response:Response)=>void
    const fetcher = vi.fn<typeof fetch>(() => new Promise(resolve => {release=resolve}))
    const pending = makeSystemOneEvaluationAdapter(options(),fetcher).evaluate({...request(),signal:abort.signal})
    const rejected = expect(pending).rejects.toMatchObject({code:'aborted',submission:'possibly_sent'})
    await Promise.resolve(); abort.abort(); await rejected
    const cancel = vi.fn(); release(new Response(new ReadableStream<Uint8Array>({cancel})))
    await Promise.resolve(); await Promise.resolve()
    expect(cancel).toHaveBeenCalledTimes(1); expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

it('uses the admitted request/response bounds when comparing structured native rubric legends', async () => {
  let nested: EvaluationContent = 'Deep original rubric'
  for (let level = 0; level < 35; level++) nested = { nested }
  const deepQuestions = { depth: { type: 'score' as const, instructions: 'Assess the original structured rubric', criteria: [nested, 'Other'] } }
  const fetcher = vi.fn<typeof fetch>(async () => json({ model: model().id, answers: { depth: {
    type: 'score', score: 0, probabilities: { '0': 1, '1': 0 }, legend: { '0': nested, '1': 'Other' },
  } } }))
  const adapter = makeSystemOneEvaluationAdapter({ ...options(), limits: { maxDepth: 64 } }, fetcher)
  expect((await adapter.evaluate({ ...request(), questions: deepQuestions })).answers.depth.score).toBe(0)
  expect(fetcher).toHaveBeenCalledTimes(1)
})


it.each([301, 302, 303, 307, 308])('refuses HTTP %s redirects without replay, body consumption or secret leakage', async status => {
  const cancel = vi.fn()
  const response = new Response(new ReadableStream<Uint8Array>({ cancel }), {
    status, headers: { Location: 'https://untrusted.invalid/private-redirect-target' },
  })
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe('https://native.example/v1/systemone')
    expect(init?.redirect).toBe('manual')
    return response
  })
  const pending = makeSystemOneEvaluationAdapter(options(), transport).evaluate(request())
  await expect(pending).rejects.toMatchObject({ code: 'http', submission: 'responded', httpStatus: status, retryable: false, provider: 'fixture-provider' })
  try { await pending } catch (error) {
    expect(JSON.stringify(error)).not.toContain('synthetic-private-key')
    expect(JSON.stringify(error)).not.toContain('private-redirect-target')
  }
  expect(transport).toHaveBeenCalledTimes(1)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(response.body?.locked).toBe(false)
})
