import { MailValidationError, type AttachmentSupport, type MailMessage } from './index.js'

/**
 * Stands in for `attachments` in an adapter that was not given any, and refuses a message with files: the email would go out
 * without them and count as sent. An empty list is no files.
 */
export const refuseFiles: AttachmentSupport<string, MailMessage & { attachments?: unknown }> = ({ attachments }) => {
  if (attachments && (attachments as unknown[]).length !== 0) throw new MailValidationError('attachments option is required', 'attachments')
  return undefined
}
