import { MailValidationError, type AttachmentSupport, type MailMessage } from './index.js'

/**
 * A message's files in the provider's own fields. An adapter that was not given `attachments` refuses a message with files:
 * the email would go out without them and count as sent. An empty list is no files.
 */
export function filesOf<M extends MailMessage>(msg: M, attachments: AttachmentSupport<string, M> | undefined): Record<string, unknown> | undefined {
  if (attachments) return attachments(msg)
  const files = (msg as { attachments?: unknown[] }).attachments
  if (files && files.length !== 0) throw new MailValidationError('attachments option is required', 'attachments')
  return undefined
}
