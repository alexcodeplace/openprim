import type { MailMessage, MailProviderError, MailResult } from '@openprim/mail'
import type { ChannelAdapter, ChannelResult, NotifyEvent, RenderedMessage } from './index.js'

export type EmailRecipient = {
  to: string
  from: string
  replyTo?: string
  /** Used when rendered.subject is absent. */
  subjectFallback?: string
  idempotencyKey?: string
}

export type EmailChannelOpts = {
  mapMessage?: (
    rendered: RenderedMessage,
    recipient: EmailRecipient,
    event?: NotifyEvent,
  ) => MailMessage
}

function defaultMapMessage(
  rendered: RenderedMessage,
  recipient: EmailRecipient,
): MailMessage {
  return {
    from: recipient.from,
    to: recipient.to,
    replyTo: recipient.replyTo,
    subject: rendered.subject ?? recipient.subjectFallback ?? 'notification',
    text: rendered.body,
    html: rendered.html,
    idempotencyKey: recipient.idempotencyKey,
  }
}

export type MailSend = (msg: MailMessage) => Promise<MailResult>

/** Thin bridge — delegates send to `@openprim/mail`, does not re-implement. */
export function createEmailChannel(
  mail: { send: MailSend },
  opts?: EmailChannelOpts,
): ChannelAdapter {
  const mapMessage = opts?.mapMessage ?? ((r, recip) => defaultMapMessage(r, recip))

  return {
    channel: 'email',
    async send(rendered, recipient): Promise<ChannelResult> {
      const msg = mapMessage(rendered, recipient as EmailRecipient)

      try {
        const result = await mail.send(msg)
        return { ok: true, id: result.id, duplicate: result.duplicate }
      } catch (err) {
        // By name and not by class: with two copies of @openprim/mail in an app, the other one's errors are of another class.
        const { name, message, retryable } = (err ?? {}) as { name?: string } & Pick<MailProviderError, 'message' | 'retryable'>
        if (name === 'MailProviderError' || name === 'MailValidationError') {
          // A message that mail refuses is refused every time.
          return { ok: false, error: { message, retryable: name === 'MailProviderError' && retryable === true, code: name } }
        }
        return {
          ok: false,
          error: {
            message: err instanceof Error ? err.message : String(err),
            retryable: true,
          },
        }
      }
    },
  }
}
