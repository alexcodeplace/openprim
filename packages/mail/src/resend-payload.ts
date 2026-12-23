import type { MailMessage } from './index.js'
import { pairs } from './pairs.js'

function toList(value: string | string[]): string[] {
  return Array.isArray(value) ? value : [value]
}

export function toResendPayload(msg: MailMessage) {
  const base = {
    from: msg.from,
    to: toList(msg.to),
    cc: msg.cc ? toList(msg.cc) : undefined,
    bcc: msg.bcc ? toList(msg.bcc) : undefined,
    subject: msg.subject,
    headers: msg.headers,
    reply_to: msg.replyTo,
    tags: msg.tags
      ? pairs(msg.tags).map(([name, value]) => ({ name, value }))
      : undefined,
  }

  if (msg.html) {
    return { ...base, html: msg.html, text: msg.text }
  }
  return { ...base, text: msg.text }
}
