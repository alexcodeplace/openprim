import type { MailMessage } from './index.js'

function toRecipients(value: string | string[]): { email: string }[] {
  const list = Array.isArray(value) ? value : [value]
  return list.map((email) => ({ email }))
}

function parseFrom(from: string): { email: string; name?: string } {
  const angle = from.match(/^(.+?)\s*<([^>]+)>$/)
  if (angle) {
    return { name: angle[1]!.trim(), email: angle[2]!.trim() }
  }
  return { email: from.trim() }
}

export function toBrevoBody(msg: MailMessage) {
  return {
    sender: parseFrom(msg.from),
    to: toRecipients(msg.to),
    cc: msg.cc ? toRecipients(msg.cc) : undefined,
    bcc: msg.bcc ? toRecipients(msg.bcc) : undefined,
    replyTo: msg.replyTo ? { email: msg.replyTo } : undefined,
    subject: msg.subject,
    htmlContent: msg.html,
    textContent: msg.text,
    headers: msg.headers,
  }
}
