import {
  createMemoryRecords,
  type RecordStore,
} from '@openprim/record-store'
import { createMailCapture, type CapturedMail } from './capture.js'
import type { AttachmentSupport, MailAdapter, MailMessage, PlainMailMessage } from './index.js'

export function createFakeMail<M extends MailMessage = PlainMailMessage>(opts?: {
  now?: () => string
  /** `captureAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'capture', M>
}): MailAdapter<M> & { store: RecordStore<CapturedMail> } {
  const store = createMemoryRecords<CapturedMail>(
    opts?.now ? { now: opts.now } : undefined,
  )
  const adapter = createMailCapture(store, { attachments: opts?.attachments })
  return Object.assign(adapter, { store })
}
