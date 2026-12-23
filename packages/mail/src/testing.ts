import {
  makeInMemoryRecordStore,
  type RecordStore,
} from '@openprim/record-store'
import { makeCaptureAdapter, type CapturedMail } from './capture.js'
import type { AttachmentSupport, MailAdapter, MailMessage, PlainMailMessage } from './index.js'

export function makeFakeMailAdapter<M extends MailMessage = PlainMailMessage>(opts?: {
  now?: () => string
  /** `captureAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'capture', M>
}): MailAdapter<M> & { store: RecordStore<CapturedMail> } {
  const store = makeInMemoryRecordStore<CapturedMail>(
    opts?.now ? { now: opts.now } : undefined,
  )
  const adapter = makeCaptureAdapter({ store, attachments: opts?.attachments })
  return Object.assign(adapter, { store })
}
