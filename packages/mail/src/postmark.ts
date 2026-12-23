import { ServerClient } from 'postmark'
import { refuseFiles } from './files.js'
import {
  MailProviderError,
  type AttachmentSupport,
  type MailAdapter,
  type MailMessage,
  type MailResult,
  type PlainMailMessage,
} from './index.js'

export type PostmarkAdapterConfig<M extends MailMessage = PlainMailMessage> = {
  serverToken: string
  /** `postmarkAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'postmark', M>
}

function toList(value: string | string[]): string {
  const list = Array.isArray(value) ? value : [value]
  return list.join(',')
}

export function makePostmarkAdapter<M extends MailMessage = PlainMailMessage>({
  serverToken,
  attachments,
}: PostmarkAdapterConfig<M>): MailAdapter<M> {
  const client = new ServerClient(serverToken)

  return {
    async send(msg: M): Promise<MailResult> {
      const files = (attachments ?? refuseFiles)(msg, 'postmark')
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
            ? Object.entries(msg.headers).map(([Name, Value]) => ({ Name, Value }))
            : undefined,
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
          err instanceof Error ? err.message : 'postmark send failed',
          'postmark',
          statusCode !== undefined && statusCode >= 500,
          err,
        )
      }
    },
  }
}
