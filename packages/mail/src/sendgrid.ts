import { parseAddress, parseAddresses } from './address.js'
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

export type SendGridAdapterConfig<M extends MailMessage = PlainMailMessage> = {
  apiKey: string
  fetchImpl?: typeof fetch
  /** `sendgridAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'sendgrid', M>
}

const SENDGRID_URL = 'https://api.sendgrid.com/v3/mail/send'

function categoriesFromTags(tags: Record<string, string> | undefined): string[] | undefined {
  if (!tags) return undefined
  const categories = pairs(tags).map(([key, value]) => `${key}:${value}`)
  if (categories.length > 10) throw new MailValidationError('sendgrid takes at most 10 tags', 'tags')
  return categories.length > 0 ? categories : undefined
}

/**
 * SendGrid's v3 mail/send API has no general request idempotency token.
 * `MailMessage.idempotencyKey` is intentionally not forwarded. Hosts that retry
 * this adapter must deduplicate the send job through the jobs IdempotencyStore.
 */
export function makeSendGridAdapter<M extends MailMessage = PlainMailMessage>({
  apiKey,
  fetchImpl = fetch,
  attachments,
}: SendGridAdapterConfig<M>): MailAdapter<M> {
  return {
    async send(msg: M): Promise<MailResult> {
      const content = [
        ...(msg.text ? [{ type: 'text/plain', value: msg.text }] : []),
        ...(msg.html ? [{ type: 'text/html', value: msg.html }] : []),
      ]
      const body = {
        personalizations: [
          {
            to: parseAddresses(msg.to),
            ...(msg.cc ? { cc: parseAddresses(msg.cc) } : {}),
            ...(msg.bcc ? { bcc: parseAddresses(msg.bcc) } : {}),
            ...(msg.headers ? { headers: msg.headers } : {}),
          },
        ],
        from: parseAddress(msg.from),
        ...(msg.replyTo ? { reply_to: parseAddress(msg.replyTo) } : {}),
        subject: msg.subject,
        content,
        ...(categoriesFromTags(msg.tags) ? { categories: categoriesFromTags(msg.tags) } : {}),
        ...(attachments ?? refuseFiles)(msg, 'sendgrid'),
      }

      let response: Response
      try {
        response = await fetchImpl(SENDGRID_URL, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        })
      } catch (error) {
        throw new MailProviderError('sendgrid request failed', 'sendgrid', true, error)
      }

      if (!response.ok) {
        throw new MailProviderError(
          `sendgrid request failed (${response.status})`,
          'sendgrid',
          response.status === 429 || response.status >= 500,
          { status: response.status, body: await response.text().catch(() => '') },
          response.status,
          response.status === 429 ? Math.max(0, Number(response.headers.get('x-ratelimit-reset')) * 1000 - Date.now()) || undefined : undefined,
        )
      }

      const id = response.headers.get('x-message-id')?.trim()
      if (!id) {
        throw new MailProviderError('sendgrid returned no x-message-id', 'sendgrid')
      }

      return { id, provider: 'sendgrid' }
    },
  }
}
