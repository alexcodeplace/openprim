import { expect, it } from 'vitest'
import type { ModelOption } from '@openprim/ai'
import { makeVercelEvaluationAdapter } from '@openprim/ai/vercel-evaluation'
import { makeMockEvaluationAdapter } from '@openprim/ai/mock'
import { isEvaluationError, type AIEvaluationAdapter, type EvaluationQuestions } from '@openprim/ai/evaluation'

const consumerTimeoutMs = 5_000

const descriptors: ModelOption[] = ['fixture/first', 'fixture/second'].map(id => ({
  id, label: id,
  capabilities: { evaluate: { protocol: 'vercel-evaluation', primitives: ['boolean', 'choice', 'score'], semantics: 'probability-distributions-v1' } },
}))

it('supports two consumer shapes through one public protocol adapter, with no model-name branch', async () => {
  let calls = 0
  const transport: typeof fetch = async (_url, init) => {
    calls++
    const input = JSON.parse(String(init?.body)) as { model: string; questions: EvaluationQuestions }
    const answers = Object.fromEntries(Object.entries(input.questions).map(([key, question]) => {
      if (question.type === 'boolean') return [key, { type: 'boolean', probability: 0.02 }]
      if (question.type === 'choice') return [key, { type: 'choice', choice: 'include', probabilities: { include: 0.8, exclude: 0.2 } }]
      return [key, { type: 'score', score: 0.75, probabilities: { '0': 0.25, '1': 0.75 } }]
    }))
    return Response.json({ model: input.model, answers })
  }
  const evaluator: AIEvaluationAdapter = makeVercelEvaluationAdapter({ apiKey: 'synthetic-only', models: descriptors }, transport)
  const news = await evaluator.evaluate({
    model: descriptors[0]!.id, state: { sources: ['Synthetic source'] }, timeoutMs: consumerTimeoutMs,
    questions: {
      relevance: { type: 'choice', instructions: 'Classify relevance.', criteria: { include: 'Relevant', exclude: 'Unrelated' } },
      evidence: { type: 'score', instructions: 'Assess supplied evidence.', criteria: ['insufficient', 'sufficient'] },
    },
  })
  const moderation = await evaluator.evaluate({
    model: descriptors[1]!.id, state: { message: 'Synthetic message' }, timeoutMs: consumerTimeoutMs,
    questions: { spam: { type: 'boolean', instructions: 'Is this spam?' } },
  })
  expect(news.answers.relevance.choice).toBe('include')
  expect(news.answers.evidence.score).toBe(0.75)
  expect(moderation.answers.spam.probability).toBe(0.02)
  expect(calls).toBe(2)
  expect(news.usage).toBeNull()
  expect(moderation.usage).toBeNull()
})

it('exposes a strict evaluation double and structural errors through public exports', async () => {
  const evaluator = makeMockEvaluationAdapter({ models: descriptors, respond: () => ({}) })
  try {
    await evaluator.evaluate({ model: descriptors[0]!.id, state: 'fixture', questions: { flag: { type: 'boolean', instructions: 'Flag?' } }, timeoutMs: consumerTimeoutMs })
    throw new Error('Expected invalid response')
  } catch (error) {
    expect(isEvaluationError(error)).toBe(true)
    expect(error).toHaveProperty('code', 'invalid_response')
  }
})
