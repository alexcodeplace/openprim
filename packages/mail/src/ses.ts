import {
  SESv2Client,
  SendEmailCommand,
  type SendEmailCommandInput,
} from '@aws-sdk/client-sesv2'
import { refuseFiles } from './files.js'
import {
  createMail,
  MailProviderError,
  MailValidationError,
  type AttachmentSupport,
  type CreateMailOpts,
  type MailAdapter,
  type MailMessage,
  type MailResult,
  type PlainMailMessage,
} from './index.js'
import { encoded, quoted } from './names.js'
import { pairs } from './pairs.js'

export type SesOptions<M extends MailMessage = PlainMailMessage> = CreateMailOpts & {
  region: string
  credentials?: {
    accessKeyId: string
    secretAccessKey: string
    sessionToken?: string
  }
  client?: SESv2Client
  /** `sesAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'ses', M>
}

/**
 * SES wants a name with other letters than ASCII in encoded words: https://docs.aws.amazon.com/ses/latest/APIReference/API_SendEmail.html
 * One with punctuation is in quotes, as in every email header (RFC 5322), because a comma would end the address.
 */
const written = (raw: string) => encoded(quoted(raw))

function toList(value: string | string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined
  return (Array.isArray(value) ? value : [value]).map(written)
}

/** SES sets these itself: https://docs.aws.amazon.com/ses/latest/dg/header-fields.html */
const OWN_HEADERS = /^(?:bcc|cc|content-disposition|content-type|date|from|message-id|mime-version|reply-to|return-path|subject|to)$/i

function toHeaders(headers: Record<string, string> | undefined): { Name: string; Value: string }[] | undefined {
  const list = pairs(headers).map(([Name, Value]) => ({ Name, Value }))
  if (list.length > 15) throw new MailValidationError('ses takes at most 15 headers', 'headers')
  for (const { Name, Value } of list) {
    if (OWN_HEADERS.test(Name) || !/^[ -~]*$/.test(Value) || Name.length > 126 || Name.length + Value.length > 996) {
      throw new MailValidationError(`ses does not take the header ${Name}`, 'headers')
    }
  }
  return list.length > 0 ? list : undefined
}

function toCommandInput(msg: MailMessage, files: Record<string, unknown> | undefined): SendEmailCommandInput {
  const body: NonNullable<SendEmailCommandInput['Content']>['Simple'] = {
    Subject: { Data: msg.subject, Charset: 'UTF-8' },
    Body: {},
    Headers: toHeaders(msg.headers),
  }

  if (msg.html) {
    body.Body!.Html = { Data: msg.html, Charset: 'UTF-8' }
  }
  if (msg.text) {
    body.Body!.Text = { Data: msg.text, Charset: 'UTF-8' }
  }

  return {
    FromEmailAddress: written(msg.from),
    Destination: {
      ToAddresses: toList(msg.to),
      CcAddresses: toList(msg.cc),
      BccAddresses: toList(msg.bcc),
    },
    ReplyToAddresses: msg.replyTo ? [written(msg.replyTo)] : undefined,
    Content: { Simple: { ...body, ...files } },
    EmailTags: msg.tags
      ? pairs(msg.tags).map(([Name, Value]) => ({ Name, Value }))
      : undefined,
  }
}

/** Email through Amazon SES. */
export function ses<M extends MailMessage = PlainMailMessage>(options: SesOptions<M>): MailAdapter<M> {
  const { region, credentials, client, attachments } = options
  const connection =
    client ??
    new SESv2Client({
      region,
      credentials,
    })

  return createMail<M>({
    async send(msg: M): Promise<MailResult> {
      const input = toCommandInput(msg, (attachments ?? refuseFiles)(msg, 'ses'))
      try {
        // msg.idempotencyKey is intentionally NOT forwarded — SESv2 SendEmail has
        // no idempotency/client-token in the API model (verified 2026-06-14). The
        // dropped field is deliberate, never silent; cross-provider exactly-once is
        // a jobs' IdempotencyStore concern at dispatch, not the provider call.
        const response = await connection.send(new SendEmailCommand(input))

        if (!response.MessageId) {
          throw new MailProviderError('ses returned no message id', 'ses', false, response)
        }

        return { id: response.MessageId, provider: 'ses' }
      } catch (err) {
        if (err instanceof MailProviderError) throw err

        const statusCode =
          typeof err === 'object' &&
          err !== null &&
          '$metadata' in err &&
          typeof err.$metadata === 'object' &&
          err.$metadata !== null &&
          'httpStatusCode' in err.$metadata &&
          typeof err.$metadata.httpStatusCode === 'number'
            ? err.$metadata.httpStatusCode
            : undefined

        throw new MailProviderError(
          'ses request failed' + (statusCode ? ` (${statusCode})` : ''),
          'ses',
          statusCode === 429 || (statusCode ?? 0) >= 500 || (err as Error)?.name === 'ThrottlingException', // that one is a 400
          err,
          statusCode,
        )
      }
    },
  }, options)
}
