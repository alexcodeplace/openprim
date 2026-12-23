import { ServerClient } from 'postmark'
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

export type PostmarkAdapterConfig<M extends MailMessage = PlainMailMessage> = {
  serverToken: string
  /** `postmarkAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'postmark', M>
}

function toList(value: string | string[]): string {
  const list = Array.isArray(value) ? value : [value]
  return list.join(',')
}

/** Postmark's metadata, which comes back in its webhooks. Its limits: https://postmarkapp.com/support/article/1125-custom-metadata-faq */
function metadataFromTags(tags: Record<string, string> | undefined): Record<string, string> | undefined {
  const entries = pairs(tags, 'tags')
  if (entries.length > 10 || entries.some(([name, value]) => name.length > 20 || value.length > 80)) {
    throw new MailValidationError('postmark takes at most 10 tags, with 20 characters in a name and 80 in a value', 'tags')
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

export function makePostmarkAdapter<M extends MailMessage = PlainMailMessage>({
  serverToken,
  attachments,
}: PostmarkAdapterConfig<M>): MailAdapter<M> {
  const client = new ServerClient(serverToken)

  return {
    async send(msg: M): Promise<MailResult> {
      const files = (attachments ?? refuseFiles)(msg, 'postmark')
      const metadata = metadataFromTags(msg.tags)
      try {
        // msg.idempotencyKey is intentionally NOT forwarded — Postmark has no
        // API-level idempotency (verified 2026-06-14). The dropped field is
        // deliberate, never silent; cross-provider exactly-once is a jobs'
        // IdempotencyStore concern at dispatch, not the provider call.
        const response = await client.sendEmail({
          From: msg.from,
          To: toList(msg.to),
          Cc: msg.cc ? toList(msg.cc) : undefined,
          Bcc: msg.bcc ? toList(msg.bcc) : undefined,
          Subject: msg.subject,
          HtmlBody: msg.html,
          TextBody: msg.text,
          ReplyTo: msg.replyTo,
          Headers: msg.headers
            ? pairs(msg.headers, 'headers').map(([Name, Value]) => ({ Name, Value }))
            : undefined,
          ...(metadata && { Metadata: metadata }),
          ...files,
        })

        return { id: response.MessageID, provider: 'postmark' }
      } catch (err) {
        const statusCode =
          typeof err === 'object' &&
          err !== null &&
          'statusCode' in err &&
          typeof err.statusCode === 'number'
            ? err.statusCode
            : undefined

        throw new MailProviderError(
          'postmark request failed' + (statusCode ? ` (${statusCode})` : ''),
          'postmark',
          statusCode === 429 || (statusCode ?? 0) >= 500,
          err,
          statusCode || undefined, // the SDK says 0 when there was no answer
        )
      }
    },
  }
}
