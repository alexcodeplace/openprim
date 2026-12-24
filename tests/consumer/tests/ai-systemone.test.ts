import { expect, expectTypeOf, it } from 'vitest'
import type { ModelOption } from '@openprim/ai'
import { makeSystemOneEvaluationAdapter } from '@openprim/ai/systemone-evaluation'

it('serves classification and moderation through the public native-protocol export', async () => {
  const models: ModelOption[] = ['fixture/native-a','fixture/native-b'].map(id => ({ id,label:id,capabilities:{
    generate:false,evaluate:{protocol:'systemone-evaluation',semantics:'probability-distributions-v1',primitives:['boolean','choice','score']},
  } }))
  let calls = 0
  const transport: typeof fetch = async (_url, init) => {
    calls++
    const body = JSON.parse(String(init?.body)) as { model:string; questions: Record<string,{type:string}> }
    return Response.json({model:body.model,answers:Object.fromEntries(Object.entries(body.questions).map(([key,q]) =>
      [key,q.type === 'noul' ? {type:'noul',noul:0.02} : {type:'choice',choice:'include',probabilities:{include:0.8,exclude:0.2}}]))})
  }
  const adapter = makeSystemOneEvaluationAdapter({provider:'native-fixture',endpoint:'https://native.example/v1/systemone',apiKey:'synthetic-only',models},transport)
  const classification = await adapter.evaluate({model:models[0]!.id,state:'Synthetic evidence',timeoutMs:5000,
    questions:{relevance:{type:'choice',instructions:'Which category?',criteria:{include:'Relevant',exclude:'Unrelated'}}}})
  const moderation = await adapter.evaluate({model:models[1]!.id,state:'Synthetic message',timeoutMs:5000,
    questions:{spam:{type:'boolean',instructions:'Is this spam?'}}})
  expectTypeOf(classification.answers.relevance.choice).toEqualTypeOf<'include'|'exclude'>()
  expect(classification.answers.relevance.choice).toBe('include')
  expect(moderation.answers.spam.probability).toBe(0.02)
  expect(calls).toBe(2)
  expect(moderation.usage).toBeNull()
  expectTypeOf(adapter).not.toHaveProperty('call')
})
