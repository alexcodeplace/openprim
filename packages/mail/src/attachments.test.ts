import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  brevoAttachments,
  captureAttachments,
  postmarkAttachments,
  resendAttachments,
  sendgridAttachments,
  sesAttachments,
  type MailWithAttachments,
} from './attachments.js'
import { makeBrevoAdapter } from './brevo.js'
import { makeCaptureAdapter } from './capture.js'
import { createMail, type MailAdapter, type MailAttachment, type MailMessage, type MailMessageWithAttachments } from './index.js'
import { makePostmarkAdapter } from './postmark.js'
import { makeResendAdapter } from './resend.js'
import { makeSendGridAdapter } from './sendgrid.js'
import { makeSesAdapter } from './ses.js'
import { makeFakeMailAdapter } from './testing.js'

const MB = 1024 * 1024
const pdf: MailAttachment = { filename: 'invoice.pdf', contentType: 'application/pdf', content: new TextEncoder().encode('%PDF-1.7') }
const message = (...attachments: MailAttachment[]): MailMessageWithAttachments =>
  ({ from: 'from@example.com', to: 'to@example.com', subject: 'Subject', html: '<p>Hi</p>', text: 'Hi', attachments })
const withFile = (part: Partial<MailAttachment>) => message(pdf, { ...pdf, ...part })
const everyProvider = { resend: resendAttachments, ses: sesAttachments, postmark: postmarkAttachments, brevo: brevoAttachments, sendgrid: sendgridAttachments }
const each = Object.entries(everyProvider) as [string, (msg: MailMessageWithAttachments) => Record<string, unknown> | undefined][]
const refusal = (run: () => unknown): Error & { field?: string } => {
  try { run() } catch (error) { return error as Error }
  throw new Error('expected a refusal')
}
/** The file names a provider gets, whatever it calls the field. */
const names = (fields: Record<string, unknown> | undefined) =>
  (Object.values(fields!)[0] as Record<string, unknown>[]).map((file) => file.filename ?? file.FileName ?? file.Name ?? file.name)

describe.each(each)('attachments for %s', (provider, attachments) => {
  it('adds nothing to a message without files', () => {
    expect(attachments(message())).toBeUndefined()
    expect(attachments({ ...message(), attachments: undefined })).toBeUndefined()
  })

  it.each([
    'חשבונית מס 1042.pdf',
    '請求書.pdf',
    'счёт № 7 (копия).pdf',
    "Zoë's résumé.pdf",
    '📎 notes.pdf',
    'می‌خواهم.pdf',
  ])('keeps the name %s as it is', (filename) => {
    expect(names(attachments(withFile({ filename })))).toEqual(['invoice.pdf', filename])
  })

  it('sends a name typed on a Mac the way other systems write it', () => {
    expect(names(attachments(withFile({ filename: 'résumé 한글.pdf'.normalize('NFD') })))).toEqual(['invoice.pdf', 'résumé 한글.pdf'.normalize('NFC')])
  })

  it.each([
    ['a line break', 'a.pdf\r\nBcc: x@example.com'],
    ['a lone line feed', 'a\nb.pdf'],
    ['a NUL', 'a.pdf\0.exe'],
    ['a next-line control', 'a\u0085b.pdf'],
    ['a line separator', 'a\u2028b.pdf'],
    ['a quote that ends the header parameter', 'a.pdf"; name="b.exe'],
    ['a backslash', 'C:\\temp\\a.pdf'],
    ['a path', '../../etc/passwd'],
    ['text turned around to hide the extension', 'invoice\u202Efdp.exe'],
    ['half a surrogate pair', 'a\uD83D.pdf'],
    ['no characters', ''],
    ['only dots and spaces', ' .. '],
    ['more than 255 characters', 'a'.repeat(252) + '.pdf'],
    ['a number', 7 as never],
  ])('refuses a file name with %s, and does not repeat it', (_, filename) => {
    const error = refusal(() => attachments(withFile({ filename })))
    expect(error).toMatchObject({ name: 'MailValidationError', field: 'attachments[1].filename' })
    expect(error.message).toBe('invalid attachments[1].filename')
  })

  it.each([
    'application/pdf\r\nBcc: x@example.com',
    'application/pdf; name=other.exe',
    'multipart/mixed; boundary=x',
    'multipart/mixed',
    'pdf',
    'application/',
    'application/pdf, text/html',
    'application/' + 'x'.repeat(70),
    7 as never,
  ])('refuses the content type %j', (contentType) => {
    const error = refusal(() => attachments(withFile({ contentType })))
    expect(error).toMatchObject({ name: 'MailValidationError', field: 'attachments[1].contentType', message: 'invalid attachments[1].contentType' })
  })

  it.each([
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-excel.sheet.macroEnabled.12',
    'image/svg+xml',
  ])('takes the content type %s', (contentType) => {
    expect(names(attachments(withFile({ contentType })))).toEqual(['invoice.pdf', 'invoice.pdf'])
  })

  it('takes a browser File without a known type, whose type is an empty string', () => {
    expect(names(attachments(withFile({ contentType: '' })))).toEqual(['invoice.pdf', 'invoice.pdf'])
  })

  it.each([
    ['text, which could be meant as base64 or as the file itself', 'JVBERi0xLjc=' as never],
    ['nothing', undefined as never],
    ['an empty file', new Uint8Array()],
    ['numbers of another width', new Uint16Array(4) as never],
  ])('refuses content that is %s', (_, content) => {
    const error = refusal(() => attachments(withFile({ content })))
    expect(error).toMatchObject({ name: 'MailValidationError', field: 'attachments[1].content', message: 'invalid attachments[1].content' })
  })

  it('refuses a list that is not a list', () => {
    expect(refusal(() => attachments({ ...message(), attachments: pdf as never }))).toMatchObject({ name: 'MailValidationError', field: 'attachments' })
    expect(refusal(() => attachments(message(null as never)))).toMatchObject({ name: 'MailValidationError', field: 'attachments[0]' })
  })
})

describe.each(each.filter(([provider]) => provider !== 'brevo'))('pictures in the HTML for %s', (_, attachments) => {
  it.each(['cid:logo', '<logo>', 'logo\r\nX: y', 'logo;x', 'lo go', '', 'x'.repeat(79)])('refuses the content ID %j', (contentId) => {
    expect(refusal(() => attachments(withFile({ contentId, contentType: 'image/png' }))))
      .toMatchObject({ name: 'MailValidationError', field: 'attachments[1].contentId', message: 'invalid attachments[1].contentId' })
  })

  it('asks for the content type, because a picture without one stays blank at some providers', () => {
    expect(refusal(() => attachments(withFile({ contentId: 'logo', contentType: undefined })))).toMatchObject({ field: 'attachments[1].contentType' })
  })
})

it('Brevo has no field for a picture in the HTML, so one is refused before anything is sent', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
  const mail = createMail(makeBrevoAdapter({ apiKey: 'key', fetchImpl, attachments: brevoAttachments }))
  await expect(mail.send(withFile({ contentId: 'logo', contentType: 'image/png' }) as never))
    .rejects.toMatchObject({ name: 'MailValidationError', field: 'attachments[1].contentId' })
  expect(fetchImpl).not.toHaveBeenCalled()
})

it('SendGrid refuses a semicolon or a comma in a file name and a semicolon in a content type, so they never leave', () => {
  for (const filename of ['Lovelace, Ada.pdf', 'a;b.pdf']) {
    expect(refusal(() => sendgridAttachments(withFile({ filename })))).toMatchObject({ field: 'attachments[1].filename' })
    expect(names(resendAttachments(withFile({ filename })))).toEqual(['invoice.pdf', filename])
  }
  const invite = { filename: 'invite.ics', contentType: 'text/calendar; method=REQUEST; charset=utf-8' }
  expect(refusal(() => sendgridAttachments(withFile(invite)))).toMatchObject({ field: 'attachments[1].contentType' })
  expect(resendAttachments(withFile(invite))).toMatchObject({ attachments: [{}, { content_type: invite.contentType }] })
})

describe('size', () => {
  // Base64 turns 3 bytes into 4, so 3/4 of a limit fills it.
  const sized = (bytes: number, text = 'Hi') => ({ ...message({ ...pdf, content: new Uint8Array(bytes) }), html: undefined, text })
  it.each([
    ['resend', resendAttachments, 40],
    ['ses', sesAttachments, 40],
    ['postmark', postmarkAttachments, 10],
    ['sendgrid', sendgridAttachments, 30],
  ] as const)('%s: an email over its limit is refused before the request', (provider, attachments, limit) => {
    expect(attachments(sized((limit * MB * 3) / 4 - 300))).toBeDefined()
    expect(refusal(() => attachments(sized((limit * MB * 3) / 4)))).toMatchObject({
      name: 'MailValidationError', field: 'attachments', message: `${provider} takes at most ${limit} MB per email, files included` })
  })

  it('counts every file, and the text in the bytes it takes on the wire', () => {
    const half = { ...pdf, content: new Uint8Array((5 * MB * 3) / 4) }
    expect(refusal(() => postmarkAttachments(message(half, half)))).toMatchObject({ field: 'attachments' })
    expect(postmarkAttachments(sized((10 * MB * 3) / 4 - 3000, 'x'.repeat(2000)))).toBeDefined()
    expect(refusal(() => postmarkAttachments(sized((10 * MB * 3) / 4 - 3000, 'ש'.repeat(2000))))).toMatchObject({ field: 'attachments' })
  })
})

describe('refusals reach the app as they are, and nothing is sent', () => {
  const bad = withFile({ filename: 'a\nb.pdf' })
  it('through every adapter', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchImpl)
    const client = { send: vi.fn() }
    try {
      for (const adapter of [
        makeResendAdapter({ apiKey: 'key', attachments: resendAttachments }),
        makeSesAdapter({ region: 'eu-west-1', client: client as never, attachments: sesAttachments }),
        makePostmarkAdapter({ serverToken: 'token', attachments: postmarkAttachments }),
        makeBrevoAdapter({ apiKey: 'key', fetchImpl, attachments: brevoAttachments }),
        makeSendGridAdapter({ apiKey: 'key', fetchImpl, attachments: sendgridAttachments }),
      ] as MailAdapter<MailMessageWithAttachments>[]) {
        await expect(createMail(adapter).send(bad)).rejects.toMatchObject({ name: 'MailValidationError', field: 'attachments[1].filename' })
      }
    } finally { vi.unstubAllGlobals() }
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(client.send).not.toHaveBeenCalled()
  })
})

it('a fake adapter records the files as base64, so a test can compare them', async () => {
  const adapter = makeFakeMailAdapter({ attachments: captureAttachments })
  await createMail(adapter).send(message({ ...pdf, contentId: 'doc' }))
  expect((await adapter.store.list()).items[0]!.record.attachments)
    .toEqual([{ filename: 'invoice.pdf', contentType: 'application/pdf', contentId: 'doc', content: btoa('%PDF-1.7') }])
})

describe('types', () => {
  const plain = createMail(makeResendAdapter({ apiKey: 'key' }))
  const able = createMail(makeResendAdapter({ apiKey: 'key', attachments: resendAttachments }))
  const brevo = createMail(makeBrevoAdapter({ apiKey: 'key', attachments: brevoAttachments }))
  type Accepts<T extends { send(msg: never): unknown }> = Parameters<T['send']>[0]

  it('an adapter without the capability does not take a message with files, not even from a variable', () => {
    expectTypeOf<MailMessageWithAttachments>().not.toExtend<Accepts<typeof plain>>()
    expectTypeOf<MailMessageWithAttachments>().toExtend<Accepts<typeof able>>()
    expectTypeOf<MailMessage>().toExtend<Accepts<typeof plain>>()
  })

  it('a function that needs files can say so', () => {
    expectTypeOf<typeof plain>().not.toExtend<MailWithAttachments>()
    expectTypeOf<typeof able>().toExtend<MailWithAttachments>()
  })

  it('Brevo takes files but no pictures in the HTML', () => {
    expectTypeOf<{ filename: string; content: Uint8Array }>().toExtend<NonNullable<Accepts<typeof brevo>['attachments']>[number]>()
    expectTypeOf<{ filename: string; content: Uint8Array; contentId: string }>().not.toExtend<NonNullable<Accepts<typeof brevo>['attachments']>[number]>()
  })

  it('one provider\'s attachments do not fit the adapter of another', () => {
    type Slot<F extends (config: never) => unknown> = NonNullable<Parameters<F>[0] extends { attachments?: infer A } ? A : never>
    expectTypeOf(sendgridAttachments).not.toExtend<Slot<typeof makeResendAdapter<MailMessageWithAttachments>>>()
    expectTypeOf(resendAttachments).toExtend<Slot<typeof makeResendAdapter<MailMessageWithAttachments>>>()
  })

  it('adapters and mail objects typed the way they were still fit', () => {
    expectTypeOf(makeResendAdapter({ apiKey: 'key' })).toExtend<MailAdapter>()
    expectTypeOf(makeResendAdapter({ apiKey: 'key', attachments: resendAttachments })).toExtend<MailAdapter>()
    expectTypeOf(plain).toExtend<ReturnType<typeof createMail>>()
    expectTypeOf(plain).toExtend<{ send: (msg: MailMessage) => Promise<{ id: string }> }>()
    expectTypeOf(makeCaptureAdapter).returns.toExtend<MailAdapter>()
  })
})
