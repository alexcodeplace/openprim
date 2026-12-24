import { afterEach, expect, it, vi } from 'vitest'
import { brevo } from './brevo.js'
import { postmarkBatch } from './batch/postmark.js'
import { postmark } from './postmark.js'
import { sendgrid } from './sendgrid.js'

afterEach(() => { vi.unstubAllGlobals() })

const adapters = {
  brevo: (apiKey: string) => brevo(apiKey, { fetch: (...request) => fetch(...request) }),
  postmark: (serverToken: string) => postmark(serverToken),
  sendgrid: (apiKey: string) => sendgrid(apiKey, { fetch: (...request) => fetch(...request) }),
}
const message = { from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Text' }

it.each(['brevo', 'postmark', 'sendgrid'] as const)('%s refuses a key that is missing or that no request can carry at once, and does not repeat it', async (name) => {
  const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ messageId: '1', MessageID: '1', ErrorCode: 0 }), { status: 200, headers: { 'content-type': 'application/json', 'x-message-id': '1' } }))
  vi.stubGlobal('fetch', request)
  for (const key of ['key-\u2028', 'מפתח', 'a\nb', '', ' ', undefined, { apiKey: 'key-1' }] as string[]) {
    const refusal = expect.objectContaining({ name: 'MailValidationError', field: 'apiKey', message: 'invalid API key' })
    expect(() => adapters[name](key)).toThrow(refusal)
    if (name === 'postmark') expect(() => postmarkBatch(key)).toThrow(refusal)
  }
  expect(request).not.toHaveBeenCalled()
  await expect(adapters[name]('key-1').send(message)).resolves.toMatchObject({ provider: name })
})
