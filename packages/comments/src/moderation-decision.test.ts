import { afterEach, describe, expect, expectTypeOf, it, vi, onTestFinished } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import type { Querier } from '@openprim/db'
import { EvaluationError, type AIEvaluationAdapter, type EvaluationErrorCode, type EvaluationSubmission } from '@openprim/ai/evaluation'
import { createMockEvaluation } from '@openprim/ai/mock'
import { ERROR_CODES, SUBMISSIONS, type DecisionErrorCode } from './decision-model.js'
import { decisionModerator, type CommentDecisionAdapter, type CommentDecisionModeratorOptions } from './moderation-decision.js'
import { getById, moderate, post } from './store.js'
import { commentsSchema, commentsTableSql, type CommentsSchema } from './schema.js'

const model = { id: 'fixture-evaluator', label: 'Synthetic evaluator', capabilities: { evaluate: {
  protocol: 'systemone-evaluation', semantics: 'probability-distributions-v1' as const, primitives: ['boolean' as const],
} } }
const input = () => ({ body: 'A synthetic comment for review.',
  author: { kind: 'guest' as const, name: 'GuestPrivateName', email: 'guest.private@example.invalid', url: 'https://guest-private.invalid' },
  target: { type: 'article', id: 'target-private-123' },
})
const options = (): CommentDecisionModeratorOptions => ({
  model: model.id, question: { type: 'boolean', instructions: 'Does the supplied body contain spam?' },
  timeoutMs: 1000, redactBody: body => body,
})
const answer = (probability: unknown) => ({ model: model.id, provider: 'fixture', usage: null, providerRequestId: null,
  answers: { spam: { type: 'boolean', probability } },
})
function adapterReturning(response: unknown): AIEvaluationAdapter {
  return { provider: 'fixture', evaluate: vi.fn(async () => response as never) }
}
function mock(probability: number) {
  return createMockEvaluation({ models: [model], respond: () => ({ spam: { type: 'boolean', probability } }) })
}
async function database() {
  const client = new PGlite()
  onTestFinished(() => client.close())
  await client.exec(commentsTableSql())
  return drizzle(client, { schema: commentsSchema }) as unknown as Querier<CommentsSchema>
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('explicit decision policy and threshold', () => {
  it.each([[0.9, 0.5, 'spam'], [0.1, 0.5, 'published'], [0.6, 0.7, 'published'], [0.5, 0.5, 'spam'], [0, 0, 'spam'], [1, 1, 'spam']] as const)
  ('maps probability %s at threshold %s to %s', async (probability, threshold, status) => {
    const moderator = decisionModerator(mock(probability), { ...options(), threshold })
    expect((await moderator.classify(input())).status).toBe(status)
  })

  it('uses the default threshold only when omitted', async () => {
    expect((await decisionModerator(mock(0.5), options()).classify(input())).status).toBe('spam')
  })

  it.each([NaN, Infinity, -0.1, 1.1, null, '0.5'])('refuses invalid threshold %s at construction', threshold => {
    expect(() => decisionModerator(mock(0.9), { ...options(), threshold } as never)).toThrow()
  })

  it.each([undefined, '', '   ', {}, []].map(instructions => ({ instructions })))('requires meaningful instructions $instructions', ({ instructions }) => {
    expect(() => decisionModerator(mock(0.9), { ...options(), question: { type: 'boolean', instructions } } as never)).toThrow()
  })

  it('requires a selected model, Boolean question, valid deadline and actual redactor', () => {
    for (const change of [{ model: '' }, { model: '../bad' }, { question: { type: 'score', instructions: 'Score', criteria: ['low', 'high'] } },
      { redactBody: undefined }, { redactBody: 'identity' }, { timeoutMs: 0 }, { timeoutMs: Infinity }, { timeoutMs: 1.5 }]) {
      expect(() => decisionModerator(mock(0.9), { ...options(), ...change } as never)).toThrow()
    }
  })

  it('does not execute configuration getters or accept unknown/prototype options', () => {
    const getter = vi.fn(() => 'private')
    const accessor = { ...options() }; Object.defineProperty(accessor, 'model', { enumerable: true, get: getter })
    for (const value of [accessor, Object.create(options()), { ...options(), privateExtension: true }]) {
      expect(() => decisionModerator(mock(0.9), value)).toThrow()
    }
    expect(getter).not.toHaveBeenCalled()
  })

  it('snapshots mutable configuration and question policy at construction', async () => {
    const configured = options()
    const respond = vi.fn((_request: unknown) => ({ spam: { type: 'boolean', probability: 0.1 } }))
    const moderator = decisionModerator(createMockEvaluation({ models: [model], respond }), configured)
    configured.model = 'other-model'; configured.threshold = 0; configured.redactBody = () => 'Changed redactor'
    Object.assign(configured.question, { instructions: 'Changed policy' })
    expect((await moderator.classify(input())).status).toBe('published')
    expect(respond.mock.calls[0]?.[0]).toMatchObject({ model: model.id, state: { body: input().body },
      questions: { spam: { instructions: 'Does the supplied body contain spam?' } } })
  })
})

describe('provider-visible state is a private-data boundary', () => {
  it('sends only redacted body and one prepared question, never author or target metadata', async () => {
    const captured: unknown[] = []
    const redactBody = vi.fn(() => 'Privacy-safe replacement text')
    const adapter = createMockEvaluation({ models: [model], respond: request => {
      captured.push(request); return { spam: { type: 'boolean', probability: 0.2 } }
    } })
    await decisionModerator(adapter, { ...options(), redactBody }).classify(input())
    expect(redactBody).toHaveBeenCalledWith(input().body)
    expect(captured).toEqual([{ model: model.id, state: { body: 'Privacy-safe replacement text' },
      questions: { spam: options().question } }])
    const wire = JSON.stringify(captured)
    for (const value of [input().author.name, input().author.email, input().author.url, input().target.id]) expect(wire).not.toContain(value)
  })

  it.each(['GuestPrivateName', 'GUEST.PRIVATE@EXAMPLE.INVALID', 'https://guest-private.invalid', 'target-private-123'])
  ('refuses known private value %s left by the redactor', async value => {
    const adapter = adapterReturning(answer(0.1))
    await expect(decisionModerator(adapter, options()).classify({ ...input(), body: `Please contact ${value}` }))
      .rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
    expect(adapter.evaluate).not.toHaveBeenCalled()
  })

  it('does not expose or allow a user identifier through the redacted body', async () => {
    const adapter = adapterReturning(answer(0.1))
    const value = { ...input(), author: { kind: 'user' as const, userId: 'user-private-456' }, body: 'user-private-456 wrote this' }
    await expect(decisionModerator(adapter, options()).classify(value)).rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
    expect(adapter.evaluate).not.toHaveBeenCalled()
  })

  it.each([undefined, null, 123, '', '   ', 'x'.repeat(10001)])('refuses malformed or oversized redacted output %# without provider I/O', async body => {
    const adapter = adapterReturning(answer(0.1))
    await expect(decisionModerator(adapter, { ...options(), redactBody: () => body } as never).classify(input()))
      .rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
    expect(adapter.evaluate).not.toHaveBeenCalled()
  })

  it('does not fall back to raw body when the redactor throws', async () => {
    const adapter = adapterReturning(answer(0.1))
    const pending = decisionModerator(adapter, { ...options(), redactBody: () => { throw new Error('private redaction failure') } }).classify(input())
    await expect(pending).rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
    await pending.catch(error => expect(String(error)).not.toContain('private redaction failure'))
    expect(adapter.evaluate).not.toHaveBeenCalled()
  })
})

describe('untrusted answers and classifier control', () => {
  it.each([undefined, null, NaN, Infinity, -0.1, 1.1, '0.9'])('rejects malformed probability %s rather than auto-publishing', async probability => {
    await expect(decisionModerator(adapterReturning(answer(probability)), options()).classify(input()))
      .rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
  })

  it.each([undefined, {}, { ...answer(0.1), model: 'other-model' }, { ...answer(0.1), answers: {} },
    { ...answer(0.1), answers: { spam: { type: 'noul', noul: 0.1 } } },
    { ...answer(0.1), answers: { ...answer(0.1).answers, unexpected: { type: 'boolean', probability: 1 } } },
    { ...answer(0.1), answers: { spam: Object.assign(Object.create({ inherited: true }), answer(0.1).answers.spam) } },
    { ...answer(0.1), answers: Object.defineProperty({ ...answer(0.1).answers }, 'hidden', { value: 1 }) },
  ])('rejects missing, mismatched or extra answers %#', async response => {
    await expect(decisionModerator(adapterReturning(response), options()).classify(input())).rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
  })

  it('preserves structured provider errors on direct calls without a second attempt', async () => {
    const evaluate = vi.fn(async () => { throw new EvaluationError('rate_limit', { provider: 'fixture', retryAfterMs: 1000 }) })
    await expect(decisionModerator({ evaluate }, options()).classify(input())).rejects.toMatchObject({ code: 'rate_limit', retryAfterMs: 1000 })
    expect(evaluate).toHaveBeenCalledTimes(1)
  })

  it('bounds a non-cooperative adapter and propagates cancellation', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    const evaluate: AIEvaluationAdapter['evaluate'] = request => {
      signal = request.signal; return new Promise(() => {})
    }
    const pending = decisionModerator({ evaluate }, { ...options(), timeoutMs: 20 }).classify(input())
    const rejected = expect(pending).rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
    await vi.advanceTimersByTimeAsync(21); await rejected
    expect(signal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not submit pre-cancelled classification', async () => {
    const controller = new AbortController(); controller.abort()
    const adapter = adapterReturning(answer(0.1))
    await expect(decisionModerator(adapter, options()).classify(input(), { signal: controller.signal, timeoutMs: 50 }))
      .rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
    expect(adapter.evaluate).not.toHaveBeenCalled()
  })
})

describe('without @openprim/ai installed', () => {
  // `pnpm typecheck` fails here when the two packages no longer fit together.
  it('takes every evaluation adapter of @openprim/ai, and knows all its error codes', () => {
    expectTypeOf<AIEvaluationAdapter>().toExtend<CommentDecisionAdapter>()
    expectTypeOf<DecisionErrorCode>().toEqualTypeOf<EvaluationErrorCode>()
    expectTypeOf<(typeof SUBMISSIONS)[number]>().toEqualTypeOf<EvaluationSubmission>()
  })

  it.each(ERROR_CODES)('hands on the error %s of @openprim/ai', async (code) => {
    for (const submission of SUBMISSIONS) {
      const evaluate = async () => { throw new EvaluationError(code, { provider: 'fixture', submission }) }
      await expect(decisionModerator({ evaluate }, options()).classify(input())).rejects.toMatchObject({ name: 'EvaluationError', code, submission })
    }
  })

  it('takes an adapter of your own', async () => {
    const evaluate = vi.fn(async ({ model }: { model: string }) => ({ model, answers: { spam: { type: 'boolean' as const, probability: 0.7 } } }))
    expect(await decisionModerator({ evaluate }, options()).classify(input())).toEqual({ status: 'spam' })
  })

  it('takes structured instructions, and what true and false mean', async () => {
    const question = { type: 'boolean' as const, instructions: { ask: 'Is it spam?', hints: ['links', 'prices'] }, criteria: { true: 'It sells something', false: 'It talks about the article' } }
    const adapter = adapterReturning(answer(0.1))
    expect(await decisionModerator(adapter, { ...options(), question }).classify(input())).toEqual({ status: 'published' })
    expect(vi.mocked(adapter.evaluate).mock.calls[0]?.[0].questions).toEqual({ spam: question })
  })

  const loop: Record<string, unknown> = {}; loop.self = loop
  // Small in memory, and without end when every part is copied.
  let doubled: unknown = 'x'
  for (let i = 0; i < 28; i++) doubled = [doubled, doubled]
  it.each([
    { criteria: { true: 'It sells something' } }, { criteria: { true: 'a', false: 'b', maybe: 'c' } }, { criteria: { true: ' ', false: 'b' } }, { criteria: null },
    { extra: true }, { instructions: loop }, { instructions: [, 'a'] }, { instructions: { at: new Date(0) } }, { instructions: { count: NaN } }, { instructions: { ask: () => 'x' } },
    { instructions: { doubled } }, { instructions: 'x'.repeat(1_048_577) }, { instructions: 'é'.repeat(600_000) },
  ])('refuses the question %#', (change) => {
    expect(() => decisionModerator(mock(0.9), { ...options(), question: { ...options().question, ...change } } as never)).toThrow()
  })

  it('runs no getter of a question or of an answer', async () => {
    const getter = vi.fn(() => 'boolean')
    const question = Object.defineProperty({ ...options().question }, 'instructions', { enumerable: true, get: getter })
    expect(() => decisionModerator(mock(0.9), { ...options(), question })).toThrow()
    const spam = Object.defineProperty({ probability: 0.1 }, 'type', { enumerable: true, get: getter })
    await expect(decisionModerator(adapterReturning({ ...answer(0.1), answers: { spam } }), options()).classify(input())).rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
    expect(getter).not.toHaveBeenCalled()
  })

  it.each([
    Object.assign(new Error('PrivateName'), { code: 'rate_limit' }),
    { name: 'EvaluationError', code: 'something_else', retryable: false, provider: 'fixture', submission: 'not_sent' },
    { name: 'EvaluationError', code: 'rate_limit', retryable: false, provider: 'fixture', submission: 'not_sent' },
    { name: 'EvaluationError', code: 'http', retryable: false, provider: 'fixture', submission: 'responded', httpStatus: 9000 },
  ])('keeps an error that only looks like one of @openprim/ai to itself %#', async (error) => {
    const evaluate = vi.fn(async () => { throw error })
    await expect(decisionModerator({ evaluate }, options()).classify(input())).rejects.toMatchObject({ code: 'COMMENT_MODERATION', detail: 'decision moderation failed' })
  })
})

describe('decision failures preserve generic moderation semantics', () => {
  it('holds malformed provider answers pending at post time and rejects queue reclassification unchanged', async () => {
    const db = await database(), actor = { userId: 'moderator', capabilities: ['comments.moderate'] }, sanitize = (text: string) => text
    const { body, target, author: { kind: _kind, ...guest } } = input()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const response of [undefined, {}, answer(undefined), answer(null), answer(NaN), answer(-1), answer(2)]) {
      const moderator = decisionModerator(adapterReturning(response), options())
      const posted = await post(db, null, { body, target, guest }, { sanitize, moderator })
      expect(posted.status).toBe('pending')
      const ref = await post(db, actor, { body, target, status: 'published' }, { sanitize })
      await expect(moderate(db, actor, ref.id, moderator)).rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
      expect((await getById(db, actor, ref.id))?.status).toBe('published')
    }
  })
})
