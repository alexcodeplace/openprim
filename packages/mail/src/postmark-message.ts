import { MailValidationError, type MailMessage } from './index.js'
import { quoted } from './names.js'
import { pairs } from './pairs.js'

/** Postmark reads a list from one text, so a name with punctuation has to be in quotes: https://postmarkapp.com/developer/user-guide/send-email-with-api */
function toList(value: string | string[]): string {
  const list = Array.isArray(value) ? value : [value]
  return list.map(quoted).join(',')
}

/** Postmark's metadata, which comes back in its webhooks. Its limits: https://postmarkapp.com/support/article/1125-custom-metadata-faq */
function metadataFromTags(tags: Record<string, string> | undefined): Record<string, string> | undefined {
  const entries = pairs(tags)
  if (entries.length > 10 || entries.some(([name, value]) => name.length > 20 || value.length > 80)) {
    throw new MailValidationError('postmark takes at most 10 tags, with 20 characters in a name and 80 in a value', 'tags')
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

export function toPostmarkMessage(msg: MailMessage, messageStream?: string) {
  const metadata = metadataFromTags(msg.tags)
  return {
    From: quoted(msg.from),
    To: toList(msg.to ?? []), // without a recipient Postmark says so
    Cc: msg.cc ? toList(msg.cc) : undefined,
    Bcc: msg.bcc ? toList(msg.bcc) : undefined,
    Subject: msg.subject,
    HtmlBody: msg.html,
    TextBody: msg.text,
    ReplyTo: msg.replyTo && quoted(msg.replyTo),
    Headers: msg.headers
      ? pairs(msg.headers).map(([Name, Value]) => ({ Name, Value }))
      : undefined,
    ...(metadata && { Metadata: metadata }),
    ...(messageStream !== undefined && { MessageStream: messageStream }),
  }
}
