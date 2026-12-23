import { parseAddress, parseAddresses } from './address.js'
import { brevoKey } from './brevo-key.js'
import { refuseFiles } from './files.js'
import {
  MailProviderError,
  MailValidationError,
  type AttachmentSupport,
  type MailAdapter,
  type MailMessage,
  type MailResult,
  type PlainMailMessage,
} from './index.js'
import { pairs } from './pairs.js'

export type BrevoAdapterConfig<M extends MailMessage = PlainMailMessage> = {
  apiKey: string
  fetchImpl?: typeof fetch
  /** `brevoAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'brevo', M>
}

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email'

/** The limit is in https://developers.brevo.com/reference/send-transac-email, without what happens to a longer name. */
function parserFor(field: string) {
  return (raw: string) => {
    const address = parseAddress(raw)
    if ([...(address.name ?? '')].length > 70) throw new MailValidationError('brevo takes at most 70 characters in a name', field)
    return address
  }
}

export function makeBrevoAdapter<M extends MailMessage = PlainMailMessage>({
  apiKey,
  fetchImpl = fetch,
  attachments,
}: BrevoAdapterConfig<M>): MailAdapter<M> {
  return {
    async send(msg: M): Promise<MailResult> {
      const tags = pairs(msg.tags, 'tags').map(([name, value]) => `${name}:${value}`)
      const key = msg.idempotencyKey && await brevoKey(msg.idempotencyKey)
      const body = {
        sender: parserFor('from')(msg.from),
        to: parseAddresses(msg.to, parserFor('to')),
        cc: msg.cc ? parseAddresses(msg.cc, parserFor('cc')) : undefined,
        bcc: msg.bcc ? parseAddresses(msg.bcc, parserFor('bcc')) : undefined,
        replyTo: msg.replyTo ? parserFor('replyTo')(msg.replyTo) : undefined,
        subject: msg.subject,
        htmlContent: msg.html,
        textContent: msg.text,
        // Brevo reads the key from here, and not from the headers of the request:
        // https://developers.brevo.com/docs/heterogenous-versions-batch-emails
        headers: key ? { ...msg.headers, idempotencyKey: key } : msg.headers,
        tags: tags.length > 0 ? tags : undefined,
        ...(attachments ?? refuseFiles)(msg, 'brevo'),
      }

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
        | { messageId?: string; code?: string; message?: string }
        | null

      if (!response.ok) {
        // The answer to a key that was used within the last 30 minutes, says the same page. It doesn't process the request.
        if (key && payload?.code === 'duplicate_parameter') return { id: key, provider: 'brevo', duplicate: true }
        throw new MailProviderError(
          `brevo request failed (${response.status})`,
          'brevo',
          response.status === 429 || response.status >= 500,
          { ...payload, status: response.status },
          response.status,
        )
      }

      if (!payload?.messageId) {
        throw new MailProviderError('brevo returned no message id', 'brevo', false, payload)
      }

      return { id: payload.messageId, provider: 'brevo' }
    },
  }
}
