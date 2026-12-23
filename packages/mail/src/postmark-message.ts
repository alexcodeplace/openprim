import type { MailMessage } from './index.js'

function toList(value: string | string[]): string {
  const list = Array.isArray(value) ? value : [value]
  return list.join(',')
}

export function toPostmarkMessage(msg: MailMessage) {
  return {
    From: msg.from,
    To: toList(msg.to),
    Cc: msg.cc ? toList(msg.cc) : undefined,
    Bcc: msg.bcc ? toList(msg.bcc) : undefined,
    Subject: msg.subject,
    HtmlBody: msg.html,
    TextBody: msg.text,
    ReplyTo: msg.replyTo,
    Headers: msg.headers
      ? Object.entries(msg.headers).map(([Name, Value]) => ({ Name, Value }))
      : undefined,
  }
}
