// The Resend adapter's transport inside workerd (vitest.cloudflare.config.ts), against the fake Resend the config's outbound
// service answers with: the Workers runtime's fetch refuses redirect "error" before any request, which a Node test with a
// stubbed fetch never sees. Keys are made up; nothing reaches Resend.
import { describe, expect, it } from 'vitest'
import { resend } from './resend.js'

const message = { from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Body', idempotencyKey: 'workerd-mail:1' }

describe('Resend adapter in the Workers runtime', () => {
  it('sends', async () => {
    expect(await resend('re_workerd_ok').send(message)).toEqual({ id: 'workerd-message', provider: 'resend' })
  })

  it('a redirect is refused and never followed (the target would acknowledge)', async () => {
    await expect(resend('re_workerd_redirect').send(message))
      .rejects.toMatchObject({ name: 'MailProviderError', retryable: false, cause: { status: 307 } })
  })
})
