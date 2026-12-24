import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelOption } from './index.js'
import { systemOneEvaluation } from './systemone-evaluation.js'

const account = 'a'.repeat(32)
const model = (id = 'fixture-one'): ModelOption => ({ id, label: id, capabilities: { evaluate: {
  protocol: 'systemone-evaluation', primitives: ['boolean', 'choice', 'score'], semantics: 'probability-distributions-v1',
} } })
const config = (id = 'fixture-one') => ({ provider: 'fixture-rest', transport: 'cloudflare-rest',
  endpoint: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@fixture/test/${id}`,
  apiKey: 'synthetic-key', models: [model(id)],
})
const questions = {
  spam: { type: 'boolean', instructions: 'Is this comment spam?' },
  route: { type: 'choice', instructions: 'Choose a route', criteria: { review: 'Review', skip: 'Skip' } },
  rank: { type: 'score', instructions: 'Rate evidence', criteria: ['None', 'Present'] },
} as const
const request = (id = 'fixture-one') => ({ model: id, state: 'Synthetic evidence', questions, timeoutMs: 1000 })
const output = (id = 'fixture-one') => ({ model: id, answers: {
  spam: { type: 'noul', noul: 0.2 },
  route: { type: 'choice', choice: 'review', probabilities: { review: 0.8, skip: 0.2 } },
  rank: { type: 'score', score: 0.7, probabilities: { '0': 0.3, '1': 0.7 } },
} })
const envelope = (id = 'fixture-one') => ({ success: true, errors: [], messages: [], result: output(id) })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('System One through explicit Cloudflare REST transport', () => {
  it('uses the same questions and normalized answers across two endpoint/model configurations', async () => {
    for (const id of ['fixture-one', 'fixture-two']) {
      const transport = vi.fn<typeof fetch>(async () => Response.json(envelope(id)))
      const response = await systemOneEvaluation(config(id), transport).evaluate(request(id))
      expect(response.answers.spam).toEqual({ type: 'boolean', probability: 0.2 })
      expect(response.answers.route.choice).toBe('review')
      expect(response.answers.rank.score).toBe(0.7)
      expect(response.usage).toBeNull()
      expect(transport).toHaveBeenCalledTimes(1)
      const [url, init] = transport.mock.calls[0]!
      expect(url).toBe(config(id).endpoint)
      expect(init?.redirect).toBe('manual')
      expect(JSON.parse(String(init?.body)).questions.spam.type).toBe('noul')
    }
  })

  it.each([
    { success: false, errors: [{ code: 1000, message: 'private failure' }], result: output() },
    { success: true, errors: [{ code: 1000, message: 'private failure' }], result: output() },
    { success: true, result: output() },
    { success: true, errors: [], result: null },
    output(),
  ])('refuses failed or malformed outer envelopes %# without trusting inner answers', async body => {
    const transport = vi.fn<typeof fetch>(async () => Response.json(body))
    const pending = systemOneEvaluation(config(), transport).evaluate(request())
    await expect(pending).rejects.toMatchObject({ submission: 'responded' })
    await pending.catch(error => expect(JSON.stringify(error)).not.toContain('private failure'))
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('never guesses envelope mode for the native protocol', async () => {
    const transport = vi.fn<typeof fetch>(async () => Response.json(envelope()))
    const native = { provider: 'fixture-native', endpoint: 'https://native.invalid/v1/systemone', apiKey: 'synthetic-key', models: [model()] }
    await expect(systemOneEvaluation(native, transport).evaluate(request())).rejects.toMatchObject({ code: 'model_mismatch' })
  })

  it('rejects a model not bound to the REST path at construction', () => {
    for (const options of [
      { ...config(), models: [model('other')] },
      { ...config(), models: [model(), model('other')] },
      { ...config(), endpoint: 'https://api.cloudflare.com/v1/systemone' },
      { ...config(), endpoint: config().endpoint + '?query=private' },
      { ...config(), transport: 'guess' },
    ]) expect(() => systemOneEvaluation(options)).toThrow()
  })

  it('rejects REST-incompatible question IDs and count before I/O', async () => {
    const transport = vi.fn<typeof fetch>()
    const adapter = systemOneEvaluation(config(), transport)
    for (const invalid of [
      { 'not a wire ID': questions.spam },
      Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`q${i}`, questions.spam])),
    ]) {
      await expect(adapter.evaluate({ ...request(), questions: invalid })).rejects.toMatchObject({ code: 'invalid_request', submission: 'not_sent' })
    }
    expect(transport).not.toHaveBeenCalled()
  })
})

it('aborts a stalled REST envelope body and releases the reader on deadline', async () => {
  vi.useFakeTimers()
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('{')) }, cancel })
  const response = new Response(body)
  const fetcher = vi.fn<typeof fetch>(async () => response)
  const pending = systemOneEvaluation(config(), fetcher).evaluate({ ...request(), timeoutMs: 20 })
  const rejected = expect(pending).rejects.toMatchObject({ code: 'timeout', submission: 'responded' })
  await vi.advanceTimersByTimeAsync(21); await rejected
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(response.body?.locked).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('normalizes only complete token usage inside a successful REST envelope', async () => {
  for (const usage of [undefined, { input_tokens: 10 }, { input_tokens: 10, output_tokens: 2 }]) {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ...envelope(), result: { ...output(), usage } }))
    const response = await systemOneEvaluation(config(), fetcher).evaluate(request())
    expect(response.usage).toEqual(usage && 'output_tokens' in usage ? { promptTokens: 10, completionTokens: 2 } : null)
  }
})
