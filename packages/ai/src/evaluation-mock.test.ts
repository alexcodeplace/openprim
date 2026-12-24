import { afterEach, expect, it, vi } from 'vitest'
import { EvaluationError } from './evaluation.js'
import { createMockEvaluation } from './mock.js'
import type { ModelOption } from './index.js'

const model: ModelOption = {
  id: 'fixture/evaluation', label: 'Fixture',
  capabilities: { evaluate: { protocol: 'fixture', primitives: ['boolean'], semantics: 'probability-distributions-v1' } },
}
const request = () => ({ model: model.id, state: 'Fixture state', questions: { flag: { type: 'boolean' as const, instructions: 'Fixture condition' } }, timeoutMs: 1_000 })
afterEach(() => vi.useRealTimers())

it('exposes the evaluation double through the existing mock subpath', async () => {
  const adapter = createMockEvaluation({ models: [model], respond: () => ({ flag: { type: 'boolean', probability: 0.25 } }) })
  const result = await adapter.evaluate(request())
  expect(result.answers.flag.probability).toBe(0.25)
  expect(result.provider).toBe('mock')
  expect(result.usage).toBeNull()
})

it('validates scripted responses and does not retry scripted faults', async () => {
  const respond = vi.fn(() => { throw new EvaluationError('rate_limit') })
  await expect(createMockEvaluation({ models: [model], respond }).evaluate(request())).rejects.toMatchObject({ code: 'rate_limit' })
  expect(respond).toHaveBeenCalledTimes(1)
  await expect(createMockEvaluation({ models: [model], respond: () => ({}) }).evaluate(request())).rejects.toMatchObject({ code: 'invalid_response' })
})

it('does not let a fixture rewrite its own validation questions', async () => {
  const adapter = createMockEvaluation({ models: [model], respond: input => {
    delete (input.questions as Record<string, unknown>).flag
    return {}
  } })
  await expect(adapter.evaluate(request())).rejects.toMatchObject({ code: 'invalid_response' })
})

it('rejects unapproved models before calling the fixture', async () => {
  const respond = vi.fn()
  await expect(createMockEvaluation({ models: [model], respond }).evaluate({ ...request(), model: 'unknown' })).rejects.toMatchObject({ code: 'unsupported_model' })
  expect(respond).not.toHaveBeenCalled()
})

it('bounds a non-cooperative fixture callback', async () => {
  vi.useFakeTimers()
  const pending = createMockEvaluation({ models: [model], respond: () => new Promise(() => undefined) }).evaluate({ ...request(), timeoutMs: 10 })
  const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout' })
  await vi.advanceTimersByTimeAsync(11)
  await assertion
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects inherited, hidden, symbol and unknown configuration fields', () => {
  const respond = vi.fn()
  const valid = { models: [model], respond }
  const invalid = [
    Object.create(valid),
    { ...valid, extra: true },
    Object.defineProperty({ ...valid }, 'limits', { value: {}, enumerable: false }),
    { ...valid, [Symbol('extra')]: true },
  ]
  for (const options of invalid) {
    expect(() => createMockEvaluation(options)).toThrow(EvaluationError)
  }
  expect(respond).not.toHaveBeenCalled()
})

it('rejects accessor configuration without running the accessor', () => {
  const getter = vi.fn(() => { throw new Error('Accessor must not run') })
  for (const field of ['models', 'respond', 'limits']) {
    const options = Object.defineProperty({ models: [model], respond: vi.fn() }, field, { get: getter, enumerable: true })
    expect(() => createMockEvaluation(options)).toThrow(EvaluationError)
  }
  expect(getter).not.toHaveBeenCalled()
})

it('accepts own-data configuration on a null prototype', async () => {
  const options = Object.assign(Object.create(null), {
    models: [model], respond: () => ({ flag: { type: 'boolean', probability: 0.4 } }),
  })
  const result = await createMockEvaluation(options).evaluate(request())
  expect(result.answers.flag.probability).toBe(0.4)
})
