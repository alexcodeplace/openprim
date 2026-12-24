import type { RecordStore } from '@openprim/record-store'
import { refuseFiles } from './files.js'
import type { AttachmentSupport, MailAdapter, MailAttachment, MailMessage, MailResult, PlainMailMessage } from './index.js'

/** What the store gets: the message as it was sent, with the content of each file as base64. */
export type CapturedMail = MailMessage & { attachments?: (Omit<MailAttachment, 'content'> & { content: string })[] }

/** Keeps every email in your store and sends none. */
export function createMailCapture<M extends MailMessage = PlainMailMessage>(store: RecordStore<CapturedMail>, opts: {
  provider?: string
  /** `captureAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'capture', M>
} = {}): MailAdapter<M> {
  return {
    async send(msg: M): Promise<MailResult> {
      const files = (opts.attachments ?? refuseFiles)(msg, 'capture')
      const stored = await store.append({ ...msg, ...files } as CapturedMail)
      return { id: stored.id, provider: opts.provider ?? 'capture' }
    },
  }
}
