import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { expect, expectTypeOf, it, onTestFinished, vi } from 'vitest'
import type { Querier } from '@openprim/db'
import { commentsSchema, commentsTableSql, getById, moderate, post, type CommentsSchema } from '@openprim/comments'
import { decisionModerator, type CommentDecisionModeratorOptions } from '@openprim/comments/moderation/decision'
import { makeSystemOneEvaluationAdapter } from '@openprim/ai/systemone-evaluation'
import { makeMockEvaluationAdapter } from '@openprim/ai/mock'
import { prepareEvaluationQuestions, type AIEvaluationAdapter } from '@openprim/ai/evaluation'

const model = { id: 'fixture-evaluator', label: 'Fixture evaluator', capabilities: { evaluate: {
  protocol: 'systemone-evaluation', primitives: ['boolean', 'choice', 'score'] as const, semantics: 'probability-distributions-v1' as const,
} } }
const options: CommentDecisionModeratorOptions = { model: model.id,
  question: { type: 'boolean', instructions: 'Does the supplied body contain spam?' },
  redactBody: () => 'Synthetic privacy-safe comment', timeoutMs: 1000,
}
const input = { body: 'PrivateEmail@example.invalid wrote this comment',
  guest: { name: 'PrivateGuest', email: 'PrivateEmail@example.invalid' },
  target: { type: 'article', id: 'private-target-id' },
}
async function database() {
  const client = new PGlite(); onTestFinished(() => client.close())
  await client.exec(commentsTableSql())
  return drizzle(client, { schema: commentsSchema }) as unknown as Querier<CommentsSchema>
}

it('composes the same public moderator over native HTTP and Cloudflare REST without leaking comment metadata', async () => {
  const db = await database()
  for (const transport of ['native', 'cloudflare-rest'] as const) {
    const fetcher = vi.fn<typeof fetch>(async () => {
      const result = { model: model.id, answers: { spam: { type: 'noul', noul: 0.9 } } }
      return Response.json(transport === 'native' ? result : { result, success: true, errors: [], messages: [] })
    })
    const endpoint = transport === 'native' ? 'https://native.invalid/v1/systemone'
      : `https://api.cloudflare.com/client/v4/accounts/${'a'.repeat(32)}/ai/run/@fixture/test/${model.id}`
    const adapter = makeSystemOneEvaluationAdapter({ provider: 'fixture', transport, endpoint, apiKey: 'synthetic-key', models: [model] }, fetcher)
    const moderator = decisionModerator(adapter, options)
    const result = await post(db, null, input, { sanitize: body => body.replace(/</g, '&lt;'), moderator })
    expect(result.status).toBe('spam')
    expect(fetcher).toHaveBeenCalledTimes(1)
    const wire = JSON.parse(String(fetcher.mock.calls[0]![1]?.body))
    expect(wire.state).toEqual({ body: 'Synthetic privacy-safe comment' })
    expect(wire.questions).toEqual({ spam: { type: 'noul', instructions: options.question.instructions } })
    for (const value of [input.guest.name, input.guest.email, input.target.id]) expect(JSON.stringify(wire)).not.toContain(value)
  }
})

it('uses the shared zero-network adapter and keeps queue status unchanged after malformed reclassification', async () => {
  const db = await database(), actor = { userId: 'moderator', capabilities: ['comments.moderate'] }
  const adapter = makeMockEvaluationAdapter({ models: [model], respond: () => ({ spam: { type: 'boolean', probability: 0.1 } }) })
  const comment = await post(db, null, input, { sanitize: text => text, moderator: decisionModerator(adapter, options) })
  expect(comment.status).toBe('published')
  const malformed: AIEvaluationAdapter = { provider: 'fixture', evaluate: async () => ({ model: model.id, answers: {} }) as never }
  await expect(moderate(db, actor, comment.id, decisionModerator(malformed, options))).rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
  expect((await getById(db, actor, comment.id))?.status).toBe('published')
})

it('preserves mapped question and choice types through built public declarations', async () => {
  const questions = prepareEvaluationQuestions({ route: { type: 'choice', instructions: 'Choose a route', criteria: { review: 'Review', archive: null } } })
  const adapter = makeMockEvaluationAdapter({ models: [model], respond: () => ({ route: { type: 'choice', choice: 'review', probabilities: { review: 1, archive: 0 } } }) })
  const result = await adapter.evaluate({ model: model.id, state: {}, questions, timeoutMs: 1000 })
  expectTypeOf(result.answers.route.choice).toEqualTypeOf<'review' | 'archive'>()
  expect(result.answers.route.choice).toBe('review')
  expect(result.usage).toBeNull()
})
