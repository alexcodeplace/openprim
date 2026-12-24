import type { ChannelAdapter, ChannelResult, NotifyEvent, RenderedMessage } from './index.js'

/** The email that your `mail.send` gets. `MailMessage` of `@openprim/mail` is the same type. */
export type EmailMessage = {
  from: string
  to: string | string[]
  replyTo?: string
  cc?: string | string[]
  bcc?: string | string[]
  subject: string
  html?: string
  text?: string
  headers?: Record<string, string>
  tags?: Record<string, string>
  idempotencyKey?: string
}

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
  ) => EmailMessage
}

function defaultMapMessage(
  rendered: RenderedMessage,
  recipient: EmailRecipient,
): EmailMessage {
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

export type MailSend = (msg: EmailMessage) => Promise<{ id: string; duplicate?: true }>

/** Sends with what you give it: `createMail` or an adapter of `@openprim/mail`, or a `send` of your own. */
export function emailChannel(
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
        const { name, message, retryable } = (err ?? {}) as { name?: string; message: string; retryable?: boolean }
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
