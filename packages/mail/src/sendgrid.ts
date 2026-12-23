import { refuseFiles } from './files.js'
import {
  MailProviderError,
  type AttachmentSupport,
  type MailAdapter,
  type MailMessage,
  type MailResult,
  type PlainMailMessage,
} from './index.js'

export type SendGridAdapterConfig<M extends MailMessage = PlainMailMessage> = {
  apiKey: string
  fetchImpl?: typeof fetch
  /** `sendgridAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'sendgrid', M>
}

const SENDGRID_URL = 'https://api.sendgrid.com/v3/mail/send'

function parseAddress(raw: string): { email: string; name?: string } {
  const angle = raw.match(/^(.+?)\s*<([^>]+)>$/)
  if (!angle) return { email: raw.trim() }
  return { name: angle[1]!.trim(), email: angle[2]!.trim() }
}

function toRecipients(value: string | string[]): Array<{ email: string; name?: string }> {
  return (Array.isArray(value) ? value : [value]).map(parseAddress)
}

function categoriesFromTags(tags: Record<string, string> | undefined): string[] | undefined {
  if (!tags) return undefined
  const categories = Object.entries(tags)
    .slice(0, 10)
    .map(([key, value]) => `${key}:${value}`)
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
            to: toRecipients(msg.to),
            ...(msg.cc ? { cc: toRecipients(msg.cc) } : {}),
            ...(msg.bcc ? { bcc: toRecipients(msg.bcc) } : {}),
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
        throw new MailProviderError(
          error instanceof Error ? error.message : 'sendgrid fetch failed',
          'sendgrid',
          true,
          error,
        )
      }

      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new MailProviderError(
          detail || `sendgrid request failed (${response.status})`,
          'sendgrid',
          response.status === 429 || response.status >= 500,
          { status: response.status },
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
