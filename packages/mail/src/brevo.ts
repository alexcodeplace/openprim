import { checkApiKey } from './api-key.js'
import { toBrevoBody } from './brevo-body.js'
import { brevoKey } from './brevo-key.js'
import { refuseFiles } from './files.js'
import {
  createMail,
  MailProviderError,
  type AttachmentSupport,
  type CreateMailOpts,
  type MailAdapter,
  type MailMessage,
  type MailResult,
  type PlainMailMessage,
} from './index.js'
import { waitMs } from './wait.js'

export type BrevoOptions<M extends MailMessage = PlainMailMessage> = CreateMailOpts & {
  fetch?: typeof fetch
  /** `brevoAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'brevo', M>
}

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email'

/** Email through Brevo. */
export function brevo<M extends MailMessage = PlainMailMessage>(apiKey: string, options: BrevoOptions<M> = {}): MailAdapter<M> {
  const { fetch: fetchImpl = fetch, attachments } = options
  checkApiKey(apiKey)
  return createMail<M>({
    async send(msg: M): Promise<MailResult> {
      const key = msg.idempotencyKey && await brevoKey(msg.idempotencyKey)
      const body = { ...toBrevoBody(msg, key), ...(attachments ?? refuseFiles)(msg, 'brevo') }

      let response: Response
      try {
        response = await fetchImpl(BREVO_URL, {
          method: 'POST',
          // Brevo answers itself. A redirect is an error, and the key and the email go nowhere else.
          redirect: 'manual',
          headers: {
            'api-key': apiKey,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify(body),
        })
      } catch (err) {
        throw new MailProviderError('brevo request failed', 'brevo', true, err)
      }

      const payload = (await response.json().catch(() => null)) as
        | { messageId?: string; code?: string; message?: string }
        | null

      if (!response.ok) {
        // The answer to a key that was used within the last 30 minutes, says https://developers.brevo.com/docs/heterogenous-versions-batch-emails. It doesn't process the request.
        if (key && payload?.code === 'duplicate_parameter') return { id: key, provider: 'brevo', duplicate: true }
        throw new MailProviderError(
          `brevo request failed (${response.status})`,
          'brevo',
          response.status === 429 || response.status >= 500,
          { ...payload, status: response.status },
          response.status,
          waitMs(response, 'x-sib-ratelimit-reset'),
        )
      }

      if (!payload?.messageId) {
        throw new MailProviderError('brevo returned no message id', 'brevo', false, payload)
      }

      return { id: payload.messageId, provider: 'brevo' }
    },
  }, options)
}
