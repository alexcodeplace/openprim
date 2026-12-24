import { parseAddress, parseAddresses } from './address.js'
import { MailValidationError, type MailMessage } from './index.js'
import { pairs } from './pairs.js'

/** The limit is in https://developers.brevo.com/reference/send-transac-email, without what happens to a longer name. */
function parserFor(field: string) {
  return (raw: string) => {
    const address = parseAddress(raw)
    if ([...(address.name ?? '')].length > 70) throw new MailValidationError('brevo takes at most 70 characters in a name', field)
    return address
  }
}

/** `key` is what `brevoKey` made of the idempotencyKey. */
export function toBrevoBody(msg: MailMessage, key: string | undefined) {
  const tags = pairs(msg.tags).map(([name, value]) => `${name}:${value}`)
  return {
    sender: parserFor('from')(msg.from),
    to: parseAddresses(msg.to, parserFor('to')),
    cc: msg.cc ? parseAddresses(msg.cc, parserFor('cc')) : undefined,
    bcc: msg.bcc ? parseAddresses(msg.bcc, parserFor('bcc')) : undefined,
    replyTo: msg.replyTo ? parserFor('replyTo')(msg.replyTo) : undefined,
    subject: msg.subject,
    htmlContent: msg.html,
    textContent: msg.text,
    // Brevo reads the key from here, and not from the headers of the request:
    // https://developers.brevo.com/docs/heterogenous-versions-batch-emails
    headers: key ? { ...msg.headers, idempotencyKey: key } : msg.headers,
    tags: tags.length > 0 ? tags : undefined,
  }
}
