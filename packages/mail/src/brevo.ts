import { toBrevoBody } from './brevo-body.js'
import { brevoKey, hasHadKey } from './brevo-key.js'
import { refuseFiles } from './files.js'
import {
  MailProviderError,
  type AttachmentSupport,
  type MailAdapter,
  type MailMessage,
  type MailResult,
  type PlainMailMessage,
} from './index.js'
import { waitMs } from './wait.js'

export type BrevoAdapterConfig<M extends MailMessage = PlainMailMessage> = {
  apiKey: string
  fetchImpl?: typeof fetch
  /** `brevoAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'brevo', M>
}

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email'

export function makeBrevoAdapter<M extends MailMessage = PlainMailMessage>({
  apiKey,
  fetchImpl = fetch,
  attachments,
}: BrevoAdapterConfig<M>): MailAdapter<M> {
  return {
    async send(msg: M): Promise<MailResult> {
      const key = msg.idempotencyKey && await brevoKey(msg.idempotencyKey)
      const body = { ...toBrevoBody(msg, key), ...(attachments ?? refuseFiles)(msg, 'brevo') }

      let response: Response
      try {
        response = await fetchImpl(BREVO_URL, {
          method: 'POST',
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
        | { messageId?: string; message?: string }
        | null

      if (!response.ok) {
        // The first email went out, so this is no failure. Brevo doesn't repeat its ID.
        if (key && hasHadKey(payload)) return { id: key, provider: 'brevo', duplicate: true }
        throw new MailProviderError(
          `brevo request failed (${response.status})`,
          'brevo',
          response.status === 429 || response.status >= 500,
          { status: response.status, ...payload },
          waitMs(response, 'x-sib-ratelimit-reset'),
        )
      }

      if (!payload?.messageId) {
        throw new MailProviderError('brevo returned no message id', 'brevo', false, payload)
      }

      return { id: payload.messageId, provider: 'brevo' }
    },
  }
}
