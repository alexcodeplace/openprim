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
import { toPostmarkMessage } from './postmark-message.js'

export type PostmarkAdapterConfig<M extends MailMessage = PlainMailMessage> = {
  serverToken: string
  /** `postmarkAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'postmark', M>
}

export function makePostmarkAdapter<M extends MailMessage = PlainMailMessage>({
  serverToken,
  attachments,
}: PostmarkAdapterConfig<M>): MailAdapter<M> {
  const client = new ServerClient(serverToken)

  return {
    async send(msg: M): Promise<MailResult> {
      const message = { ...toPostmarkMessage(msg), ...(attachments ?? refuseFiles)(msg, 'postmark') }
      try {
        // msg.idempotencyKey is intentionally NOT forwarded — Postmark has no
        // API-level idempotency (verified 2026-06-14). The dropped field is
        // deliberate, never silent; cross-provider exactly-once is a jobs'
        // IdempotencyStore concern at dispatch, not the provider call.
        const response = await client.sendEmail(message)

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
          statusCode !== undefined && statusCode >= 500,
          err,
        )
      }
    },
  }
}
