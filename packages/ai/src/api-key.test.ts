import { expect, it, vi } from 'vitest'
import { anthropic } from './anthropic.js'
import { google } from './google.js'
import { openaiCompat } from './openai-compat.js'

const providers = { anthropic, google, openaiCompat }

it.each(['anthropic', 'google', 'openaiCompat'] as const)('%s refuses its options in the place of the key, and a key that is missing', (name) => {
  for (const key of [{ apiKey: 'key' }, undefined, null] as unknown as string[]) {
    expect(() => providers[name](key)).toThrow(`${name} needs your API key as text`)
  }
})

it('takes an empty key only for a server or a client of your own', async () => {
  for (const key of ['', ' ']) {
    expect(() => anthropic(key)).toThrow('anthropic needs your API key as text')
    expect(() => google(key)).toThrow('google needs your API key as text')
    expect(() => openaiCompat(key)).toThrow('openaiCompat needs your API key as text')
    expect(() => google(key, { createClient: () => { throw new Error('not asked yet') } })).not.toThrow()
  }
  const answer = { model: 'local', choices: [{ message: { content: 'Hello' }, finish_reason: 'stop' }] }
  const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(answer), { headers: { 'content-type': 'application/json' } }))
  const local = openaiCompat('', { baseUrl: 'http://localhost:11434/v1', fetch: fetcher })
  await expect(local.call({ model: 'local', messages: [{ role: 'user', content: 'Hi' }] })).resolves.toMatchObject({ content: 'Hello' })
})
