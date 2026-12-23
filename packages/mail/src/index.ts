/** Bounce / complaint / unsubscribe webhook payload shape. */
export type SuppressionEvent = {
  type: 'bounce' | 'complaint' | 'unsubscribe'
  email: string
  provider?: string
  raw?: unknown
}

export type MailMessage = {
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
  /**
   * Provider-side dedup key — forwarded to the provider's native idempotency
   * mechanism where one exists (resend → Idempotency-Key header; brevo →
   * idempotencyKey among the headers in the body, as a UUID made from yours,
   * which it remembers for 30 minutes).
   * Postmark, SES and SendGrid have NO API-level idempotency, so this one field
   * is dropped for those adapters (documented in each).
   *
   * FOOTGUN: combined with `retry` (CreateMailOpts), a retry against a
   * non-supporting provider (postmark/ses/sendgrid) can double-send. For those, dedup the
   * send-job one layer up via jobs' IdempotencyStore at dispatch — mail does not
   * own cross-provider exactly-once.
   */
  idempotencyKey?: string
}

/** A file that goes with an email. `@openprim/mail/attachments` has what each provider needs to send one. */
export type MailAttachment = {
  /** The name the reader sees, such as `invoice.pdf`. Any language works. Paths, double quotes and line breaks don't. */
  filename: string
  content: Uint8Array
  /** Such as `application/pdf`. Resend, Amazon SES and Brevo can tell from the file name when you leave it out. */
  contentType?: string
  /** Puts a picture inside the HTML: `contentId: 'logo'` is what `<img src="cid:logo">` shows. Pass its contentType too. */
  contentId?: string
}

export type MailMessageWithAttachments = MailMessage & { attachments?: MailAttachment[] }

/** What an adapter without attachments sends. A message with files is a type error there, because the files would be lost. */
export type PlainMailMessage = MailMessage & { attachments?: never }

/** Turns a message's files into one provider's own fields. The adapter names its provider, so that another one's can refuse. */
export type AttachmentSupport<Provider extends string, M extends MailMessage = MailMessageWithAttachments> =
  (msg: M, provider?: Provider) => Record<string, unknown> | undefined

export type MailResult = {
  id: string
  provider: string
  /**
   * Brevo has had this idempotencyKey in the last 30 minutes, so it sent nothing now. That says nothing about the first try:
   * the email may have gone out or not. `id` is the key as Brevo got it.
   */
  duplicate?: true
}

export type MailAdapter<M extends MailMessage = MailMessage> = {
  send(msg: M): Promise<MailResult>
}

export class MailError extends Error {}

export class MailValidationError extends MailError {
  override readonly name = 'MailValidationError'

  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message)
  }
}

export class MailProviderError extends MailError {
  override readonly name = 'MailProviderError'

  constructor(
    message: string,
    readonly provider: string,
    readonly retryable = false,
    /** The provider's own words are in here. They can quote an address, so log `message` and not the whole error. */
    readonly cause?: unknown,
    /** The status of the provider's answer. Without one there was no answer, or none that says what became of the email. */
    readonly status?: number,
    /** How long the provider asks to wait before the next try, when it said so. */
    readonly retryAfterMs?: number,
  ) {
    super(message)
  }
}

/** RFC5322-shaped local-part@domain (angle-addr and display-name tolerated). */
const EMAIL_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/

/** Ends a header, and what follows would be a header of its own. */
const LINE_BREAK = /[\r\n]/

/**
 * One address, alone or behind a name: `Ada <ada@example.com>`. A name with an @ could hold an address of its own, and a
 * provider that reads the text as a list would send to it. A comma ends that address, and an open quote or parenthesis takes
 * the real one away, so such a name has neither once its closed quotes and parentheses are gone.
 */
function isValidAddress(raw: string): boolean {
  const [, name = '', address = raw] = raw.match(/^([^<]*)<([^<>]+)>\s*$/) ?? []
  return EMAIL_RE.test(address.trim()) && !LINE_BREAK.test(raw) &&
    !(name.includes('@') && (/[,;\\]/.test(name) || /["(]/.test(name.replace(/"[^"]*"|\([^()]*\)/g, ''))))
}

function validateAddressField(
  value: string | string[] | undefined,
  field: string,
): void {
  if (value === undefined) return
  const list = Array.isArray(value) ? value : [value]
  list.forEach((entry, place) => {
    if (!isValidAddress(entry)) {
      // The place and not the address: errors end up in logs and answers.
      throw new MailValidationError(`invalid address in ${field}${Array.isArray(value) ? `[${place}]` : ''}`, field)
    }
  })
}

/** Trust-boundary floor — malformed addresses never reach an adapter. */
export function validateMessage(msg: MailMessage): void {
  if (!msg.from?.trim()) {
    throw new MailValidationError('from is required', 'from')
  }
  if (!msg.subject?.trim()) {
    throw new MailValidationError('subject is required', 'subject')
  }
  if (!msg.html?.trim() && !msg.text?.trim()) {
    throw new MailValidationError('html or text is required', 'html')
  }
  if (LINE_BREAK.test(msg.subject)) {
    throw new MailValidationError('subject has a line break', 'subject')
  }
  for (const [name, value] of Object.entries(msg.headers ?? {})) {
    if (value === null || !/^[!-9;-~]+$/.test(name) || LINE_BREAK.test(value)) {
      throw new MailValidationError('invalid headers', 'headers')
    }
  }
  if (Object.values<string | null>(msg.tags ?? {}).includes(null)) {
    throw new MailValidationError('invalid tags', 'tags')
  }

  validateAddressField(msg.from, 'from')
  validateAddressField(msg.to, 'to')
  validateAddressField(msg.replyTo, 'replyTo')
  validateAddressField(msg.cc, 'cc')
  validateAddressField(msg.bcc, 'bcc')
}

export type CreateMailOpts = {
  /**
   * Invoked around adapter.send — host decides retry policy for transient failures.
   *
   * FOOTGUN: a retry against a provider with no native idempotency (postmark/ses)
   * can double-send. `idempotencyKey` only protects providers that support it
   * (resend/brevo). For the rest, dedup the send-job one layer up via jobs'
   * IdempotencyStore at dispatch — mail does not own cross-provider exactly-once.
   */
  retry?: (attempt: () => Promise<MailResult>) => Promise<MailResult>
}

export function createMail<M extends MailMessage = MailMessage>(adapter: MailAdapter<M>, opts?: CreateMailOpts) {
  return {
    async send(msg: M): Promise<MailResult> {
      validateMessage(msg)
      const attempt = () => adapter.send(msg)
      if (opts?.retry) {
        return opts.retry(attempt)
      }
      return attempt()
    },
  }
}

/**
 * Interpolation for plain-text messages and ordinary HTML text slots.
 */
export { render } from '@openprim/util/template/text'
export { HtmlTemplateContextError, isHtmlTemplateContextError, renderHtml } from '@openprim/util/template'
