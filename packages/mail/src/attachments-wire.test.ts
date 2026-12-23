// The request each provider gets for one message with a file and a picture, down to the bytes. SES and Postmark go through
// their real SDKs with a transport that answers here, because an SDK decides what reaches the wire (SES encodes the content).
import { SESv2Client } from '@aws-sdk/client-sesv2'
import { Resend } from 'resend'
import { afterEach, expect, it, vi } from 'vitest'
import { brevoAttachments, postmarkAttachments, resendAttachments, sendgridAttachments, sesAttachments } from './attachments.js'
import { makeBrevoAdapter } from './brevo.js'
import { createMail, type MailMessageWithAttachments } from './index.js'
import { makePostmarkAdapter } from './postmark.js'
import { makeResendAdapter } from './resend.js'
import { makeSendGridAdapter } from './sendgrid.js'
import { makeSesAdapter } from './ses.js'

/** Node's Buffer, which this package's types leave out because it also runs where there is none. */
const { Buffer } = globalThis as unknown as { Buffer: { from(data: ArrayLike<number>): Uint8Array & { toString(encoding: 'base64'): string } } }

afterEach(() => { vi.unstubAllGlobals() })

const invoice = { filename: 'חשבונית 1042.pdf', contentType: 'application/pdf', content: Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe]) }
const logo = { filename: 'logo.png', contentType: 'image/png', content: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), contentId: 'logo' }
const notes = { filename: 'notes.md', content: new TextEncoder().encode('# hi') }
const plain = { from: 'Shop <from@example.com>', to: 'to@example.com', subject: 'Your invoice', html: '<img src="cid:logo">', text: 'Attached' }
const message: MailMessageWithAttachments = { ...plain, attachments: [invoice, logo, notes] }
const [INVOICE, LOGO, NOTES] = ['JVBERgD//g==', 'iVBORw==', 'IyBoaQ==']

const answering = (body: unknown, init?: ResponseInit) => vi.fn<typeof fetch>(async () =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, ...init }))
const sentBody = (fetchImpl: ReturnType<typeof answering>) => {
  expect(fetchImpl).toHaveBeenCalledTimes(1)
  return JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body))
}

it('Resend, and the same request as its own SDK makes', async () => {
  const fetchImpl = answering({ id: 'resend-1' })
  await createMail(makeResendAdapter({ apiKey: 'key', fetchImpl, attachments: resendAttachments })).send(message)
  const body = sentBody(fetchImpl)
  expect(body.attachments).toEqual([
    { filename: 'חשבונית 1042.pdf', content: INVOICE, content_type: 'application/pdf' },
    { filename: 'logo.png', content: LOGO, content_type: 'image/png', content_id: 'logo' },
    { filename: 'notes.md', content: NOTES },
  ])

  const sdkFetch = answering({ id: 'resend-2' })
  vi.stubGlobal('fetch', sdkFetch)
  await new Resend('key', { baseUrl: 'https://api.resend.com' }).emails.send({ ...plain, to: [plain.to], attachments: [
    { ...invoice, content: INVOICE }, { ...logo, content: LOGO }, { ...notes, content: NOTES } ] })
  expect(body).toEqual(sentBody(sdkFetch))
})

it('Amazon SES, which gets base64 once', async () => {
  const requests: { path: string; body: Uint8Array }[] = []
  const client = new SESv2Client({
    region: 'eu-west-1',
    credentials: { accessKeyId: 'offline', secretAccessKey: 'offline' },
    requestHandler: { handle: async (request: { path: string; body: Uint8Array }) => {
      requests.push(request)
      return { response: { statusCode: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"MessageId":"ses-1"}') } }
    } } as never,
  })
  await expect(createMail(makeSesAdapter({ region: 'eu-west-1', client, attachments: sesAttachments })).send(message))
    .resolves.toEqual({ id: 'ses-1', provider: 'ses' })
  expect(requests).toHaveLength(1)
  expect(requests[0]!.path).toBe('/v2/email/outbound-emails')
  expect(JSON.parse(new TextDecoder().decode(requests[0]!.body)).Content.Simple).toEqual({
    Subject: { Data: 'Your invoice', Charset: 'UTF-8' },
    Body: { Html: { Data: plain.html, Charset: 'UTF-8' }, Text: { Data: 'Attached', Charset: 'UTF-8' } },
    Attachments: [
      { FileName: 'חשבונית 1042.pdf', RawContent: INVOICE, ContentType: 'application/pdf', ContentDisposition: 'ATTACHMENT', ContentTransferEncoding: 'BASE64' },
      { FileName: 'logo.png', RawContent: LOGO, ContentType: 'image/png', ContentDisposition: 'INLINE', ContentId: 'logo', ContentTransferEncoding: 'BASE64' },
      { FileName: 'notes.md', RawContent: NOTES, ContentDisposition: 'ATTACHMENT', ContentTransferEncoding: 'BASE64' },
    ],
  })
})

it.each([
  ['a Uint8Array', () => new Uint8Array([1, 2, 3])],
  ['a Node Buffer, whose slice() is not a copy', () => Buffer.from([1, 2, 3])],
])('Amazon SES gets the bytes of %s as they were when send() was called', async (_, make) => {
  const bodies: Uint8Array[] = []
  const client = new SESv2Client({
    region: 'eu-west-1',
    // The SDK waits for these before it reads the message.
    credentials: async () => { await new Promise((resolve) => setTimeout(resolve, 20)); return { accessKeyId: 'offline', secretAccessKey: 'offline' } },
    requestHandler: { handle: async (request: { body: Uint8Array }) => {
      bodies.push(request.body)
      return { response: { statusCode: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"MessageId":"ses-1"}') } }
    } } as never,
  })
  const content = make()
  const sending = createMail(makeSesAdapter({ region: 'eu-west-1', client, attachments: sesAttachments })).send({ ...plain, attachments: [{ filename: 'a.bin', content }] })
  content.fill(0)
  await sending
  expect(JSON.parse(new TextDecoder().decode(bodies[0]!)).Content.Simple.Attachments[0].RawContent).toBe('AQID')
})

it('Postmark, whose content ID starts with cid:', async () => {
  const fetchImpl = answering({ MessageID: 'pm-1', ErrorCode: 0, Message: 'OK', SubmittedAt: '2026-12-23T00:00:00Z' })
  vi.stubGlobal('fetch', fetchImpl)
  await createMail(makePostmarkAdapter({ serverToken: 'token', attachments: postmarkAttachments })).send(message)
  expect(String(fetchImpl.mock.calls[0]![0])).toBe('https://api.postmarkapp.com/email')
  expect(sentBody(fetchImpl)).toMatchObject({ Subject: 'Your invoice', HtmlBody: plain.html, Attachments: [
    { Name: 'חשבונית 1042.pdf', Content: INVOICE, ContentType: 'application/pdf' },
    { Name: 'logo.png', Content: LOGO, ContentType: 'image/png', ContentID: 'cid:logo' },
    { Name: 'notes.md', Content: NOTES, ContentType: 'application/octet-stream' },
  ] })
})

it('Brevo, which takes a name and the content', async () => {
  const fetchImpl = answering({ messageId: 'br-1' }, { status: 201 })
  await createMail(makeBrevoAdapter({ apiKey: 'key', fetchImpl, attachments: brevoAttachments })).send({ ...plain, attachments: [invoice, notes] })
  expect(sentBody(fetchImpl)).toEqual({
    sender: { name: 'Shop', email: 'from@example.com' }, to: [{ email: 'to@example.com' }], subject: 'Your invoice',
    htmlContent: plain.html, textContent: 'Attached',
    attachment: [{ name: 'חשבונית 1042.pdf', content: INVOICE }, { name: 'notes.md', content: NOTES }],
  })
})

it('SendGrid, which says how each file is shown', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 202, headers: { 'x-message-id': 'sg-1' } }))
  await createMail(makeSendGridAdapter({ apiKey: 'key', fetchImpl, attachments: sendgridAttachments })).send(message)
  expect(sentBody(fetchImpl)).toEqual({
    personalizations: [{ to: [{ email: 'to@example.com' }] }], from: { name: 'Shop', email: 'from@example.com' }, subject: 'Your invoice',
    content: [{ type: 'text/plain', value: 'Attached' }, { type: 'text/html', value: plain.html }],
    attachments: [
      { filename: 'חשבונית 1042.pdf', content: INVOICE, type: 'application/pdf', disposition: 'attachment' },
      { filename: 'logo.png', content: LOGO, type: 'image/png', disposition: 'inline', content_id: 'logo' },
      { filename: 'notes.md', content: NOTES, type: 'application/octet-stream', disposition: 'attachment' },
    ],
  })
})

it('a message without files makes the same request whether or not the adapter can attach', async () => {
  const bodies = []
  for (const attachments of [undefined, resendAttachments]) {
    const fetchImpl = answering({ id: 'resend-1' })
    await createMail(makeResendAdapter({ apiKey: 'key', fetchImpl, attachments })).send(plain)
    bodies.push(String(fetchImpl.mock.calls[0]![1]!.body))
  }
  expect(bodies[0]).toBe(bodies[1])
})

it('Resend gets a minute for a message with files, and 15 seconds as before without them', async () => {
  vi.useFakeTimers()
  try {
    const pending = (attachments: MailMessageWithAttachments['attachments']) => {
      const state = { settled: false }
      createMail(makeResendAdapter({ apiKey: 'key', fetchImpl: () => new Promise(() => {}), attachments: resendAttachments }))
        .send({ ...plain, attachments }).catch(() => { state.settled = true })
      return state
    }
    const without = pending(undefined), withFiles = pending([invoice])
    await vi.advanceTimersByTimeAsync(15_000)
    expect([without.settled, withFiles.settled]).toEqual([true, false])
    await vi.advanceTimersByTimeAsync(45_000)
    expect(withFiles.settled).toBe(true)
  } finally { vi.useRealTimers() }
})
