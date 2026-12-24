import { expect, it, vi } from 'vitest'
import { brevo } from './brevo.js'
import { sendgrid } from './sendgrid.js'

const message = { from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Text' }

it.each([['brevo', brevo], ['sendgrid', sendgrid]] as const)('%s does not follow a redirect, so the key and the email stay with the provider', async (provider, make) => {
  for (const status of [301, 302, 303, 307, 308]) {
    const request = vi.fn<typeof fetch>(async () => new Response(null, { status, headers: { location: 'https://elsewhere.invalid/' } }))
    await expect(make('synthetic-key', { fetch: request }).send(message)).rejects.toMatchObject({ name: 'MailProviderError', provider, retryable: false })
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0]![1]?.redirect).toBe('manual')
  }
})
