// Attachments inside workerd (vitest.cloudflare.config.ts). The fake providers there decode what arrived and answer with the
// length and SHA-256 of each file as the message ID, so a file large enough to need many base64 pieces must arrive whole.
import { expect, it } from 'vitest'
import { brevoAttachments, resendAttachments, sendgridAttachments } from './attachments.js'
import { makeBrevoAdapter } from './brevo.js'
import { createMail, type MailAdapter, type MailMessageWithAttachments } from './index.js'
import { makeResendAdapter } from './resend.js'
import { makeSendGridAdapter } from './sendgrid.js'

const content = new Uint8Array(700_001)
for (let i = 0; i < content.length; i++) content[i] = (i * 31 + (i >> 8)) & 255
const attachments = [{ filename: 'חשבונית.pdf', contentType: 'application/pdf', content }]
const message = { from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Body', attachments }

it.each([
  ['resend', makeResendAdapter({ apiKey: 're_workerd_files', attachments: resendAttachments })],
  ['brevo', makeBrevoAdapter({ apiKey: 'workerd', attachments: brevoAttachments })],
  ['sendgrid', makeSendGridAdapter({ apiKey: 'workerd', attachments: sendgridAttachments })],
] as [string, MailAdapter<MailMessageWithAttachments>][])('%s gets the whole file', async (provider, adapter) => {
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', content))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  expect(await createMail(adapter).send(message)).toEqual({ id: `700001-${digest}`, provider })
})
