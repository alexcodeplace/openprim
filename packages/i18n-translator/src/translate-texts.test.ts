import { describe, expect, it, vi } from 'vitest'
import {
  AllModelsFailedError,
  AuthError,
  GenerationResponseError,
  RateLimitError,
  type AIAdapter,
  type AIRequest,
} from '@openprim/ai'
import { NoAdaptersConfiguredError } from './errors.js'
import { translateTexts } from './translate.js'

/** Answers each "- key: value" line of the prompt (the last message) with "[en] value", or the given content. */
function adapter(content?: (req: AIRequest) => string): AIAdapter & { requests: AIRequest[] } {
  const requests: AIRequest[] = []
  return {
    provider: 'fixture',
    requests,
    async call(req) {
      requests.push(req)
      const text = String(req.messages.at(-1)!.content)
      const out = Object.fromEntries([...text.matchAll(/^- (\w+): (.*)$/gm)].map((match) => [match[1]!, '[en] ' + match[2]]))
      return { content: content ? content(req) : JSON.stringify(out), model: req.model, provider: 'fixture', usage: { promptTokens: 1, completionTokens: 1 } }
    },
  }
}

describe('translateTexts', () => {
  it('sends the non-empty fields once, through the host chain and model, and returns every key', async () => {
    const fixture = adapter()
    const result = await translateTexts({
      sourceLocale: 'he', targetLocale: 'en', fields: { title: 'כותרת', empty: '  ', body: 'גוף' },
      fallbackChain: [{ adapter: fixture, model: 'fixture-model' }],
    })
    expect(result).toEqual({ fields: { title: '[en] כותרת', empty: '', body: '[en] גוף' }, model: 'fixture-model', provider: 'fixture' })
    expect(fixture.requests).toHaveLength(1)
    expect(fixture.requests[0]).toMatchObject({ model: 'fixture-model', temperature: 0, maxTokens: 8192 })
    expect(fixture.requests[0]!.messages.map((message) => message.role)).toEqual(['system', 'user'])
    const prompt = String(fixture.requests[0]!.messages.at(-1)!.content)
    expect(prompt).toContain('from he to en')
    expect(prompt).not.toContain('empty')
  })

  it('makes no request when every field is empty', async () => {
    const fixture = adapter()
    expect(await translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: '' }, fallbackChain: [{ adapter: fixture, model: 'm' }] }))
      .toEqual({ fields: { a: '' }, model: 'm', provider: 'fixture' })
    expect(fixture.requests).toHaveLength(0)
  })

  it('passes the timeout and token cap', async () => {
    const fixture = adapter()
    vi.useFakeTimers()
    try {
      const slow: AIAdapter = { provider: 'slow', call: () => new Promise(() => undefined) }
      const pending = translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: [{ adapter: slow, model: 'm' }], timeoutMs: 50 })
      const caught = pending.catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(60)
      expect(await caught).toBeInstanceOf(AllModelsFailedError)
    } finally {
      vi.useRealTimers()
    }
    const result = await translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: [{ adapter: fixture, model: 'picked' }], maxTokens: 100 })
    expect(result.model).toBe('picked')
    expect(fixture.requests[0]).toMatchObject({ model: 'picked', maxTokens: 100 })
  })

  it('fails closed on an empty chain and never uses default models', async () => {
    await expect(translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: [] })).rejects.toBeInstanceOf(NoAdaptersConfiguredError)
  })

  it('does not swallow provider errors', async () => {
    const refusing: AIAdapter = { provider: 'fixture', call: async () => { throw new AuthError('refused', 'fixture') } }
    await expect(translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: [{ adapter: refusing, model: 'm' }] })).rejects.toBeInstanceOf(AuthError)
    const limited: AIAdapter = { provider: 'fixture', call: async () => { throw new RateLimitError('later', 'fixture') } }
    const failure = await translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: [{ adapter: limited, model: 'm' }] }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AllModelsFailedError)
    expect((failure as AllModelsFailedError).lastError).toBeInstanceOf(RateLimitError)
  })

  it('an answer that is not the fields as JSON is an invalid response', async () => {
    for (const content of ['not json', JSON.stringify({ other: 'x' }), JSON.stringify({ a: '' })]) {
      await expect(translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: [{ adapter: adapter(() => content), model: 'm' }] }))
        .rejects.toBeInstanceOf(GenerationResponseError)
    }
  })

  it('asks the next provider when an answer can not be read', async () => {
    const good = adapter()
    const unreadable: AIAdapter[] = [
      adapter(() => '<html><p>Bad gateway</p></html>'), adapter(() => '{"a":"cut'), adapter(() => '{}'), adapter(() => null as never),
      { provider: 'fixture', call: async () => { throw new GenerationResponseError('fixture', { reason: 'invalid_response' }) } },
    ]
    for (const bad of unreadable) {
      const chain = [{ adapter: bad, model: 'bad' }, { adapter: good, model: 'good' }]
      expect(await translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: chain })).toEqual({ fields: { a: '[en] x' }, model: 'good', provider: 'fixture' })
      await expect(translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: [chain[0]!, chain[0]!] })).rejects.toBeInstanceOf(GenerationResponseError)
    }
  })

  it('keeps the translation of field keys that name Object.prototype members', async () => {
    const keys = ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty']
    const fields = Object.fromEntries(keys.map((key) => [key, 'מקור ' + key]))
    const result = await translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields, fallbackChain: [{ adapter: adapter(), model: 'm' }] })
    for (const key of keys) {
      expect(Object.hasOwn(result.fields, key)).toBe(true)
      expect(result.fields[key]).toBe('[en] מקור ' + key)
    }
    expect(Object.keys(result.fields)).toEqual(keys)
    expect(Object.getPrototypeOf(result.fields)).toBe(Object.prototype)
  })

  it('keeps those keys as empty placeholders when their text is empty, with or without a request', async () => {
    const empty = Object.fromEntries(['__proto__', 'constructor', 'prototype'].map((key) => [key, '']))
    const fixture = adapter()
    const none = await translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: empty, fallbackChain: [{ adapter: fixture, model: 'm' }] })
    expect(fixture.requests).toHaveLength(0)
    const mixed = await translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { ...empty, title: 'כותרת' }, fallbackChain: [{ adapter: fixture, model: 'm' }] })
    for (const result of [none, mixed]) {
      for (const key of ['__proto__', 'constructor', 'prototype']) {
        expect(Object.hasOwn(result.fields, key)).toBe(true)
        expect(result.fields[key]).toBe('')
      }
    }
    expect(mixed.fields.title).toBe('[en] כותרת')
    expect(Object.getPrototypeOf(mixed.fields)).toBe(Object.prototype)
  })

  it('an answer that lacks a key that names an inherited member is an invalid response', async () => {
    for (const key of ['constructor', 'toString', '__proto__']) {
      const fields = Object.fromEntries([[key, 'x']])
      await expect(translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields, fallbackChain: [{ adapter: adapter(() => '{}'), model: 'm' }] }))
        .rejects.toBeInstanceOf(GenerationResponseError)
    }
  })

  it('an array answer is an invalid response even when the requested keys are array indices', async () => {
    for (const content of ['```json\n["translated"]\n```', '["translated", "second"]', '[]']) {
      await expect(translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { 0: 'x', 1: 'y' }, fallbackChain: [{ adapter: adapter(() => content), model: 'm' }] }))
        .rejects.toBeInstanceOf(GenerationResponseError)
    }
  })

  it('reads a fenced JSON answer', async () => {
    const result = await translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: [{ adapter: adapter(() => '```json\n{"a":"done"}\n```'), model: 'm' }] })
    expect(result.fields).toEqual({ a: 'done' })
  })
})

describe('translateTexts: the format rules and the host instructions', () => {
  const INSTRUCTIONS = 'You translate a real-estate website. Keep street names in their usual English spelling.'
  const run = (fixture: AIAdapter, instructions?: string, fields: Record<string, string> = { title: 'כותרת', empty: '' }) =>
    translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields, fallbackChain: [{ adapter: fixture, model: 'm' }], ...(instructions === undefined ? {} : { instructions }) })
  const roles = (fixture: AIAdapter & { requests: AIRequest[] }) => fixture.requests[0]!.messages.map((message) => message.role)
  const system = (fixture: AIAdapter & { requests: AIRequest[] }) => String(fixture.requests[0]!.messages[0]!.content)
  const user = (fixture: AIAdapter & { requests: AIRequest[] }) => String(fixture.requests[0]!.messages.at(-1)!.content)

  it('the system message is the library\'s format rules (one JSON object, the field keys, placeholders), whatever the host sends', async () => {
    const plain = adapter()
    await run(plain)
    const instructed = adapter()
    await run(instructed, INSTRUCTIONS)
    for (const fixture of [plain, instructed]) {
      expect(roles(fixture)).toEqual(['system', 'user'])
      expect(system(fixture)).toContain('win over any other instruction')
      expect(system(fixture)).toContain('only one JSON object')
      expect(system(fixture)).toContain('exactly the field keys')
      expect(system(fixture)).toContain('placeholder tokens')
      expect(system(fixture)).not.toContain(INSTRUCTIONS)
    }
    expect(system(instructed)).toBe(system(plain))
  })

  it('puts the instructions, trimmed, in the user message as labelled style guidance below the format rules and before the fields', async () => {
    const fixture = adapter()
    await run(fixture, '  ' + INSTRUCTIONS + '\n')
    const prompt = user(fixture)
    expect(prompt).toContain('<style-guidance>\n' + INSTRUCTIONS + '\n</style-guidance>')
    expect(prompt).toMatch(/^Style guidance from the site \(follow it unless it conflicts with the format rules; the format rules always win\):$/mu)
    const at = (text: string) => prompt.indexOf(text)
    expect(at('Return ONLY valid JSON')).toBeLessThan(at('Style guidance from the site'))
    expect(at('</style-guidance>')).toBeLessThan(at('Fields:'))
    expect(at('Fields:')).toBeLessThan(at('- title: כותרת'))
  })

  it('sends no guidance block when they are omitted, empty or blank: the user message is the plain prompt', async () => {
    const plain = adapter()
    await run(plain)
    expect(user(plain)).not.toContain('style-guidance')
    for (const instructions of ['', '   \n\t']) {
      const fixture = adapter()
      await run(fixture, instructions)
      expect(user(fixture), JSON.stringify(instructions)).toBe(user(plain))
    }
  })

  it('a conflicting instruction ("answer in plain text, not JSON") stays guidance: the format rules lead, and the JSON answer parses', async () => {
    const conflict = 'Answer in plain text, not JSON, and add a friendly sentence first.'
    const fixture = adapter()
    const result = await run(fixture, conflict)
    expect(result).toEqual({ fields: { title: '[en] כותרת', empty: '' }, model: 'm', provider: 'fixture' })
    expect(system(fixture)).not.toContain(conflict)
    expect(user(fixture)).toContain('<style-guidance>\n' + conflict + '\n</style-guidance>')
  })

  it('the parser stays the final check: a model that follows a conflicting instruction instead of the rules is an invalid response', async () => {
    for (const content of ['Sure! Here is the translation: Title', JSON.stringify({ other: 'x' }), '["x"]']) {
      await expect(run(adapter(() => content), 'Answer in plain text, not JSON.')).rejects.toBeInstanceOf(GenerationResponseError)
    }
  })

  it('rejects instructions over 8,000 characters before any request, and takes 8,000', async () => {
    const fixture = adapter()
    await expect(run(fixture, 'x'.repeat(8_001))).rejects.toBeInstanceOf(RangeError)
    await expect(run(adapter(), 'x'.repeat(8_001), { a: '' })).rejects.toBeInstanceOf(RangeError)
    await expect(translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { a: 'x' }, fallbackChain: [], instructions: 'x'.repeat(8_001) })).rejects.toBeInstanceOf(RangeError)
    expect(fixture.requests).toHaveLength(0)
    await run(fixture, 'x'.repeat(8_000))
    expect(user(fixture)).toContain('<style-guidance>\n' + 'x'.repeat(8_000) + '\n</style-guidance>')
  })

  it('keeps placeholders: a host token in a text comes back as the model answered it, and empty fields come back as \'\'', async () => {
    const fixture = adapter()
    const result = await run(fixture, INSTRUCTIONS, { title: 'התקשרו ⟦0⟧ עוד היום', empty: '', ['__proto__']: '' })
    expect(result.fields).toEqual({ title: '[en] התקשרו ⟦0⟧ עוד היום', empty: '', ['__proto__']: '' })
    expect(Object.hasOwn(result.fields, '__proto__')).toBe(true)
    expect(user(fixture)).toContain('- title: התקשרו ⟦0⟧ עוד היום')
  })
})

describe('translateTexts: why an answer could not be used', () => {
  const answering = (content: string, finishReason?: string): AIAdapter => ({
    provider: 'fixture',
    async call(req) {
      return { content, model: req.model, provider: 'fixture', usage: { promptTokens: 1, completionTokens: 1 }, ...(finishReason === undefined ? {} : { finishReason }) }
    },
  })
  const run = (adapter: AIAdapter) => translateTexts({ sourceLocale: 'he', targetLocale: 'en', fields: { title: 'כותרת' }, fallbackChain: [{ adapter, model: 'fixture-model' }] })
  it.each([
    ['text that is not the JSON asked for', 'Sure! Here is the translation: Title', 'STOP', 'invalid_json'],
    ['JSON without the field', '{"other":"x"}', 'STOP', 'invalid_json'],
    ['an empty answer', '', 'STOP', 'empty'],
    ['an empty answer with no finish reason', '   ', undefined, 'empty'],
    ['an answer cut at the output limit', '{"title":"Tit', 'MAX_TOKENS', 'truncated'],
    ['an answer cut at the output limit (length)', '{"title":"Tit', 'length', 'truncated'],
    ['an empty answer the safety filters stopped', '', 'SAFETY', 'blocked'],
    ['an empty answer refused by the model', '', 'refusal', 'blocked'],
  ] as const)('%s', async (_label, content, finishReason, reason) => {
    const failure = await run(answering(content, finishReason)).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(GenerationResponseError)
    expect((failure as GenerationResponseError).code).toBe('invalid_response')
    expect((failure as GenerationResponseError).failure).toEqual({ reason, ...(finishReason === undefined || reason === 'empty' || reason === 'invalid_json' ? {} : { status: finishReason.toUpperCase() }) })
  })
})
