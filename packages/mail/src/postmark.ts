import { ServerClient } from 'postmark'
import { checkApiKey, checkIsText } from './api-key.js'
import { refuseFiles } from './files.js'
import { createMail, type AttachmentSupport, type CreateMailOpts, type MailAdapter, type MailMessage, type MailResult, type PlainMailMessage } from './index.js'
import { toPostmarkError } from './postmark-error.js'
import { toPostmarkMessage } from './postmark-message.js'

export type PostmarkOptions<M extends MailMessage = PlainMailMessage> = CreateMailOpts & {
  /**
   * The ID of the message stream, such as `broadcast` for newsletters. Without one, Postmark takes its stream for transactional
   * email, `outbound`: https://postmarkapp.com/developer/api/email-api
   */
  messageStream?: string
  /** `postmarkAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'postmark', M>
}

/** Email through Postmark. */
export function postmark<M extends MailMessage = PlainMailMessage>(serverToken: string, options: PostmarkOptions<M> = {}): MailAdapter<M> {
  const { messageStream, attachments } = options
  checkIsText(serverToken)
  const client = new ServerClient(serverToken)

  return createMail<M>({
    async send(msg: M): Promise<MailResult> {
      checkApiKey(serverToken)
      const message = { ...toPostmarkMessage(msg, messageStream), ...(attachments ?? refuseFiles)(msg, 'postmark') }
      try {
        // msg.idempotencyKey is intentionally NOT forwarded — Postmark has no
        // API-level idempotency (verified 2026-06-14). The dropped field is
        // deliberate, never silent; cross-provider exactly-once is a jobs'
        // IdempotencyStore concern at dispatch, not the provider call.
        const response = await client.sendEmail(message)

        return { id: response.MessageID, provider: 'postmark' }
      } catch (err) {
        throw toPostmarkError(err)
      }
    },
  }, options)
}
