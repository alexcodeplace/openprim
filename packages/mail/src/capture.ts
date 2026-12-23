import type { RecordStore } from '@openprim/record-store'
import { refuseFiles } from './files.js'
import type { AttachmentSupport, MailAdapter, MailAttachment, MailMessage, MailResult, PlainMailMessage } from './index.js'

/** What the store gets: the message as it was sent, with the content of each file as base64. */
export type CapturedMail = MailMessage & { attachments?: (Omit<MailAttachment, 'content'> & { content: string })[] }

export function makeCaptureAdapter<M extends MailMessage = PlainMailMessage>(opts: {
  store: RecordStore<CapturedMail>
  provider?: string
  /** `captureAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'capture', M>
}): MailAdapter<M> {
  return {
    async send(msg: M): Promise<MailResult> {
      const files = (opts.attachments ?? refuseFiles)(msg, 'capture')
      const stored = await opts.store.append({ ...msg, ...files } as CapturedMail)
      return { id: stored.id, provider: opts.provider ?? 'capture' }
    },
  }
}
