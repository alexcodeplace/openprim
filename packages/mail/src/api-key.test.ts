import { afterEach, expect, it, vi } from 'vitest'
import { makeBrevoAdapter } from './brevo.js'
import { makePostmarkAdapter } from './postmark.js'
import { makeSendGridAdapter } from './sendgrid.js'

afterEach(() => { vi.unstubAllGlobals() })

const adapters = {
  brevo: (apiKey: string) => makeBrevoAdapter({ apiKey, fetchImpl: (...request) => fetch(...request) }),
  postmark: (serverToken: string) => makePostmarkAdapter({ serverToken }),
  sendgrid: (apiKey: string) => makeSendGridAdapter({ apiKey, fetchImpl: (...request) => fetch(...request) }),
}
const message = { from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Text' }

it.each(['brevo', 'postmark', 'sendgrid'] as const)('%s refuses a key that no request can carry before it asks, and does not repeat it', async (name) => {
  const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ messageId: '1', MessageID: '1', ErrorCode: 0 }), { status: 200, headers: { 'content-type': 'application/json', 'x-message-id': '1' } }))
  vi.stubGlobal('fetch', request)
  for (const key of ['key-\u2028', 'מפתח', 'a\nb']) {
    await expect(adapters[name](key).send(message)).rejects.toMatchObject({ name: 'MailValidationError', field: 'apiKey', message: 'invalid API key' })
  }
  expect(request).not.toHaveBeenCalled()
  await expect(adapters[name]('key-1').send(message)).resolves.toMatchObject({ provider: name })
})
