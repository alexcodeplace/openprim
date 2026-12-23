import {
  MailValidationError,
  type AttachmentSupport,
  type MailAttachment,
  type MailMessage,
  type MailMessageWithAttachments,
  type MailResult,
} from './index.js'

export type { MailAttachment, MailMessageWithAttachments } from './index.js'

/** An adapter or a mail object that sends files, for a function that needs one. */
export type MailWithAttachments = { send: (msg: MailMessageWithAttachments) => Promise<MailResult> }

/** Brevo has no field that places a picture in the HTML. */
export type BrevoAttachment = MailAttachment & { contentId?: never }

export type BrevoMessageWithAttachments = MailMessage & { attachments?: BrevoAttachment[] }

/**
 * What could end the header a provider writes the name into, or show the reader another name: control characters, quotes,
 * slashes, half a surrogate pair, the marks that turn text around ("invoice\u202Efdp.exe" reads as "invoiceexe.pdf"), and the
 * start of an encoded word, which some mail programs turn back into any of these.
 */
const UNSAFE_NAME = /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069"/\\]|=\?/u
/** A plain type, with the two parameters that text files and calendar invites use. Another could rename or split the file. */
const CONTENT_TYPE = /^(?=.{1,78}$)(?!multipart\/)[\w!#$&^.+-]+\/[\w!#$&^.+-]+(?:; ?(?:charset|method)=[\w-]+)*$/i
const CONTENT_ID = /^[\w.@+-]{1,78}$/
/** What can stand inside the HTML. An SVG, under any of its names, could show the reader its own content as the app's. */
const PICTURE = /^image\/(?!.*(?:svg|xml))/i
/** SES takes 500 parts, and the text and the HTML are parts too. */
const MOST_FILES = 100
/** The larger reading of "MB", so that nothing a provider would take is refused here. */
const MB = 1024 * 1024
const UNKNOWN_TYPE = 'application/octet-stream'

/** The field and never its value: a file name can be personal, and it ends up in logs. */
function refuse(field: string): never {
  throw new MailValidationError(`invalid ${field}`, field)
}

function utf8Bytes(text = ''): number {
  return new TextEncoder().encode(text).length
}

/** In whole groups of 3 bytes, so each piece's base64 joins onto the one before, and small enough to be the arguments of one call. */
function base64(bytes: Uint8Array): string {
  let text = ''
  for (let start = 0; start < bytes.length; start += 32_766) {
    // apply takes the bytes as they are. Spreading them into the call makes a 29 MB file four times as slow.
    text += btoa(String.fromCharCode.apply(null, bytes.subarray(start, start + 32_766) as unknown as number[]))
  }
  return text
}

/**
 * Checks every file and the size of the whole email, then names the files the way one provider does. The lengths are SES's,
 * the shortest of the five, so a name that is too long is too long everywhere and not only after a change of provider.
 */
function toFields(
  msg: MailMessageWithAttachments,
  adapter: string | undefined,
  provider: string,
  limitMb: number,
  field: string,
  toWire: (file: MailAttachment, at: string) => Record<string, unknown>,
): Record<string, unknown> | undefined {
  const { attachments, html, text } = msg
  if (attachments == null) return undefined
  // In plain JavaScript they can get into another adapter, whose provider would not know the fields and leave the files out.
  if (adapter !== undefined && adapter !== provider) throw new MailValidationError(`these attachments are for ${provider}`, 'attachments')
  if (!Array.isArray(attachments)) refuse('attachments')
  if (attachments.length > MOST_FILES) throw new MailValidationError(`an email takes at most ${MOST_FILES} files`, 'attachments')

  let size = utf8Bytes(html) + utf8Bytes(text)
  const contentIds = new Set<string>()
  // Unlike map, this also sees a gap in the list.
  const files = Array.from(attachments, (file: MailAttachment | undefined, index) => {
    const at = `attachments[${index}]`
    if (!file) refuse(at)
    const { content, contentId } = file
    // macOS writes é as two characters, and other systems then show them apart. A name can get longer by this, so it comes first.
    const filename = typeof file.filename === 'string' ? file.filename.normalize('NFC') : ''
    // A browser's File has an empty type when it doesn't know one.
    const contentType = file.contentType || undefined
    if (filename.length > 255 || !/[^.\s]/.test(filename) || UNSAFE_NAME.test(filename)) {
      refuse(`${at}.filename`)
    }
    // The name on the tag holds for a Node Buffer and for bytes from another realm.
    if (content?.[Symbol.toStringTag] !== 'Uint8Array' || !content.length) refuse(`${at}.content`)
    if (contentType !== undefined && !(typeof contentType === 'string' && CONTENT_TYPE.test(contentType))) refuse(`${at}.contentType`)
    if (contentId !== undefined) {
      if (typeof contentId !== 'string' || !CONTENT_ID.test(contentId) || contentIds.has(contentId)) refuse(`${at}.contentId`)
      if (contentType === undefined || !PICTURE.test(contentType)) refuse(`${at}.contentType`)
      contentIds.add(contentId)
    }
    size += Math.ceil(content.length / 3) * 4 + utf8Bytes(filename)
    return { filename, content, contentType, contentId }
  })
  if (size >= limitMb * MB) {
    throw new MailValidationError(`${provider} takes at most ${limitMb} MB per email, files included`, 'attachments')
  }
  return files.length ? { [field]: files.map((file, index) => toWire(file, `attachments[${index}]`)) } : undefined
}

export const resendAttachments: AttachmentSupport<'resend'> = (msg, adapter) =>
  toFields(msg, adapter, 'resend', 40, 'attachments', ({ filename, content, contentType, contentId }) => ({
    filename,
    content: base64(content),
    content_type: contentType,
    content_id: contentId,
  }))

export const sesAttachments: AttachmentSupport<'ses'> = (msg, adapter) =>
  toFields(msg, adapter, 'ses', 40, 'Attachments', ({ filename, content, contentType, contentId }) => ({
    FileName: filename,
    RawContent: new Uint8Array(content), // a copy, because the SDK reads it later, when the app may have reused the bytes
    ContentType: contentType,
    ContentDisposition: contentId ? 'INLINE' : 'ATTACHMENT',
    ContentId: contentId,
    ContentTransferEncoding: 'BASE64', // SES writes the file into the email as 7-bit text otherwise
  }))

export const postmarkAttachments: AttachmentSupport<'postmark'> = (msg, adapter) =>
  toFields(msg, adapter, 'postmark', 10, 'Attachments', ({ filename, content, contentType = UNKNOWN_TYPE, contentId }) => ({
    Name: filename,
    Content: base64(content),
    ContentType: contentType,
    ContentID: contentId && `cid:${contentId}`,
  }))

/** Brevo goes by the file name's extension: its API has no field for the content type. It publishes no size limit. */
export const brevoAttachments: AttachmentSupport<'brevo', BrevoMessageWithAttachments> = (msg, adapter) =>
  toFields(msg, adapter, 'brevo', Infinity, 'attachment', ({ filename, content, contentId }, at) => {
    if (contentId) throw new MailValidationError('brevo cannot place a picture in the HTML', `${at}.contentId`)
    return { name: filename, content: base64(content) }
  })

export const sendgridAttachments: AttachmentSupport<'sendgrid'> = (msg, adapter) =>
  toFields(msg, adapter, 'sendgrid', 30, 'attachments', ({ filename, content, contentType = UNKNOWN_TYPE, contentId }, at) => {
    if (/[;,]/.test(filename)) refuse(`${at}.filename`)
    if (contentType.includes(';')) refuse(`${at}.contentType`)
    return {
      filename,
      content: base64(content),
      type: contentType,
      disposition: contentId ? 'inline' : 'attachment',
      content_id: contentId,
    }
  })

/** For `@openprim/mail/capture` and `@openprim/mail/testing`: the record keeps each file as base64. */
export const captureAttachments: AttachmentSupport<'capture'> = (msg, adapter) =>
  toFields(msg, adapter, 'capture', Infinity, 'attachments', (file) => ({ ...file, content: base64(file.content) }))
