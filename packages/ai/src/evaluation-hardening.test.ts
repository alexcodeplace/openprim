import { describe, expect, it, vi } from 'vitest'
import type { ModelOption } from './index.js'
import { prepareEvaluationQuestions, prepareEvaluationRequest, type EvaluationQuestions } from './evaluation.js'
import { createMockEvaluation } from './mock.js'
import { systemOneEvaluation } from './systemone-evaluation.js'

const model: ModelOption = { id: 'fixture-model', label: 'Synthetic evaluator', capabilities: {
  evaluate: { protocol: 'systemone-evaluation', primitives: ['boolean', 'choice', 'score'], semantics: 'probability-distributions-v1' },
} }

describe('required meaningful evaluation policy', () => {
  it.each([undefined, '', '   ', {}, []].map(instructions => ({ instructions })))('rejects empty instructions $instructions before transport', async ({ instructions }) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ model: model.id, answers: { spam: { type: 'noul', noul: 0.1 } } }))
    const adapter = systemOneEvaluation({ provider: 'fixture', endpoint: 'https://fixture.invalid/v1/systemone', apiKey: 'synthetic-key', models: [model] }, fetcher)
    await expect(adapter.evaluate({ model: model.id, state: 'Text', questions: { spam: { type: 'boolean', instructions } }, timeoutMs: 1000 } as never))
      .rejects.toMatchObject({ code: 'invalid_request', submission: 'not_sent' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects empty supplied Boolean meanings and Score levels while allowing empty state', () => {
    const invalid: EvaluationQuestions[] = [
      { spam: { type: 'boolean', instructions: 'Is this spam?', criteria: { true: '', false: 'Not spam' } } },
      { score: { type: 'score', instructions: 'Rate support', criteria: ['Unsupported', {}] } },
    ]
    for (const questions of invalid) {
      expect(() => prepareEvaluationRequest({ model: model.id, state: {}, questions, timeoutMs: 1000 }, model)).toThrow()
    }
    const valid = { spam: { type: 'boolean', instructions: { question: 'Is this spam?' } } } as const
    expect(prepareEvaluationRequest({ model: model.id, state: {}, questions: valid, timeoutMs: 1000 }, model).input.state).toEqual({})
  })
})

it('prepares a detached policy without model admission or provider dispatch', () => {
  const original = { spam: { type: 'boolean' as const, instructions: { question: 'Does this body contain spam?' } } }
  const prepared = prepareEvaluationQuestions(original)
  original.spam.instructions.question = 'Mutated after admission'
  expect(prepared.spam.instructions.question).toBe('Does this body contain spam?')
  const getter = vi.fn(() => 'private')
  const invalid = Object.defineProperty({}, 'spam', { enumerable: true, get: getter })
  expect(() => prepareEvaluationQuestions(invalid)).toThrow()
  expect(getter).not.toHaveBeenCalled()
  expect(() => prepareEvaluationQuestions({}, { maxNodes: 5 })).toThrow()
  expect(() => prepareEvaluationQuestions(original, { maxRequestBytes: 2 })).toThrow()
})

it('makes script exhaustion and mismatched question answers fail instead of repeating a success', async () => {
  const questions = { spam: { type: 'boolean', instructions: 'Is this spam?' } } as const
  const script: unknown[] = [{ spam: { type: 'boolean', probability: 0.1 } }]
  const adapter = createMockEvaluation({ models: [model], respond: () => script.shift() })
  const request = { model: model.id, state: 'Synthetic text', questions, timeoutMs: 1000 }
  expect((await adapter.evaluate(request)).answers.spam.probability).toBe(0.1)
  await expect(adapter.evaluate(request)).rejects.toMatchObject({ code: 'invalid_response' })
  const mismatch = createMockEvaluation({ models: [model], respond: () => ({ other: { type: 'boolean', probability: 0.1 } }) })
  await expect(mismatch.evaluate(request)).rejects.toMatchObject({ code: 'invalid_response' })
})
