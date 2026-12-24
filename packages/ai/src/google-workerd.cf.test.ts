// The Google adapter's own transport inside workerd (vitest.cloudflare.config.ts): models.list and generateContent through the
// Workers runtime's fetch, which refuses redirect "error" before any request, against the fake Google the config's outbound
// service answers with. Keys are made up; nothing reaches Google.
import { describe, expect, it } from 'vitest'
import { google } from './google.js'

const request = { model: 'fixture-text', messages: [{ role: 'user' as const, content: 'Hello' }], responseFormat: 'json' as const }

describe('Google adapter in the Workers runtime', () => {
  it('lists the models of a key', async () => {
    expect(await google('workerd-ok').listModels())
      .toEqual([{ id: 'fixture-text', label: 'Fixture text', capabilities: { generate: true }, output: 'unknown', systemInstruction: 'unknown' }])
  })

  it('generates', async () => {
    const response = await google('workerd-ok').callWithMetadata(request)
    expect(response).toMatchObject({ content: '{"title":"Hello"}', usage: { promptTokens: 3, completionTokens: 4 } })
  })

  it('an invalid key is an AuthError, for the list and for generation', async () => {
    const adapter = google('workerd-invalid-key')
    await expect(adapter.listModels()).rejects.toMatchObject({ name: 'AuthError' })
    await expect(adapter.callWithMetadata(request)).rejects.toMatchObject({ name: 'AuthError' })
  })

  it('a redirect is a FatalError and is never followed (the target would answer a valid list)', async () => {
    const adapter = google('workerd-redirect')
    await expect(adapter.listModels()).rejects.toMatchObject({ name: 'FatalError', retryable: false })
    await expect(adapter.callWithMetadata(request)).rejects.toMatchObject({ name: 'FatalError', retryable: false })
  })
})
