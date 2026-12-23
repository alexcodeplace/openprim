import { parseAddress, parseAddresses } from './address.js'
import type { MailMessage } from './index.js'

/** `key` is what `brevoKey` made of the idempotencyKey. */
export function toBrevoBody(msg: MailMessage, key: string | undefined) {
  const tags = Object.entries(msg.tags ?? {}).map(([name, value]) => `${name}:${value}`)
  return {
    sender: parseAddress(msg.from),
    to: parseAddresses(msg.to),
    cc: msg.cc ? parseAddresses(msg.cc) : undefined,
    bcc: msg.bcc ? parseAddresses(msg.bcc) : undefined,
    replyTo: msg.replyTo ? parseAddress(msg.replyTo) : undefined,
    subject: msg.subject,
    htmlContent: msg.html,
    textContent: msg.text,
    // Brevo reads the key from here, and not from the headers of the request:
    // https://developers.brevo.com/docs/heterogenous-versions-batch-emails
    headers: key ? { ...msg.headers, idempotencyKey: key } : msg.headers,
    tags: tags.length > 0 ? tags : undefined,
  }
}
