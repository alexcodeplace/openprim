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
import { makeInMemoryRecordStore } from '@openprim/record-store'
import { makeCaptureAdapter } from './capture.js'
import { createMail, type MailAdapter, type MailAttachment, type MailMessage, type MailMessageWithAttachments } from './index.js'
import { makePostmarkAdapter } from './postmark.js'
import { makeResendAdapter } from './resend.js'
import { makeSendGridAdapter } from './sendgrid.js'
import { makeSesAdapter } from './ses.js'
import { makeFakeMailAdapter } from './testing.js'

/** Node's Buffer, which this package's types leave out because it also runs where there is none. */
const { Buffer } = globalThis as unknown as { Buffer: { from(data: ArrayLike<number>): Uint8Array & { toString(encoding: 'base64'): string } } }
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
    ['characters that become three when written the usual way', '\uFB2C'.repeat(100) + '.pdf'],
    ['an encoded word, which some mail programs turn back into a path', '=?utf-8?B?Li4vLi4vZXZpbC5leGU=?='],
    ['an encoded word that hides the extension', 'invoice =?utf-8?Q?=2Eexe?='],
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

  it('takes 100 files and no more', () => {
    expect(names(attachments(message(...Array<MailAttachment>(100).fill(pdf))))).toHaveLength(100)
    expect(refusal(() => attachments(message(...Array<MailAttachment>(101).fill(pdf)))))
      .toMatchObject({ name: 'MailValidationError', field: 'attachments', message: 'an email takes at most 100 files' })
  })

  it('refuses a list that is not a list', () => {
    expect(refusal(() => attachments({ ...message(), attachments: pdf as never }))).toMatchObject({ name: 'MailValidationError', field: 'attachments' })
    expect(refusal(() => attachments(message(null as never)))).toMatchObject({ name: 'MailValidationError', field: 'attachments[0]' })
    expect(refusal(() => attachments({ ...message(), attachments: [, pdf] as never }))).toMatchObject({ name: 'MailValidationError', field: 'attachments[0]' })
  })
})

describe.each(each.filter(([provider]) => provider !== 'brevo'))('pictures in the HTML for %s', (_, attachments) => {
  it.each(['cid:logo', '<logo>', 'logo\r\nX: y', 'logo;x', 'lo go', '', 'x'.repeat(79)])('refuses the content ID %j', (contentId) => {
    expect(refusal(() => attachments(withFile({ contentId, contentType: 'image/png' }))))
      .toMatchObject({ name: 'MailValidationError', field: 'attachments[1].contentId', message: 'invalid attachments[1].contentId' })
  })

  it.each([undefined, '', 'text/html', 'application/pdf', 'image/svg+xml', 'IMAGE/SVG+XML', 'image/svg', 'image/x-svg+xml', 'image/vnd.svg+xml', 'image/svgz', 'image/other+xml'])('refuses %j as the type of a picture', (contentType) => {
    // Some providers show a picture without a type as blank. HTML and SVG could bring their own content into the app's email.
    expect(refusal(() => attachments(withFile({ contentId: 'logo', contentType })))).toMatchObject({ field: 'attachments[1].contentType' })
  })

  it('refuses two pictures with the same ID, because either one could show', () => {
    const logo = { ...pdf, contentId: 'logo', contentType: 'image/png' }
    expect(refusal(() => attachments(message(logo, logo)))).toMatchObject({ field: 'attachments[1].contentId', message: 'invalid attachments[1].contentId' })
    expect(attachments(message(logo, { ...logo, contentId: 'footer' }))).toBeDefined()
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

  it('counts the file names', () => {
    const file = { ...pdf, content: new Uint8Array((10 * MB * 3) / 4 - 300) }
    expect(postmarkAttachments(message(file))).toBeDefined()
    expect(refusal(() => postmarkAttachments(message({ ...file, filename: 'あ'.repeat(251) + '.pdf' })))).toMatchObject({ field: 'attachments' })
  })

  it('counts every file, and the text in the bytes it takes on the wire', () => {
    const half = { ...pdf, content: new Uint8Array((5 * MB * 3) / 4) }
    expect(refusal(() => postmarkAttachments(message(half, half)))).toMatchObject({ field: 'attachments' })
    expect(postmarkAttachments(sized((10 * MB * 3) / 4 - 3000, 'x'.repeat(2000)))).toBeDefined()
    expect(refusal(() => postmarkAttachments(sized((10 * MB * 3) / 4 - 3000, 'ש'.repeat(2000))))).toMatchObject({ field: 'attachments' })
  })
})

it('encodes every size and a view into a larger buffer the way Node does', () => {
  for (const size of [1, 2, 3, 4, 32_765, 32_766, 32_767, 65_531, 65_532, 65_533, 200_001]) {
    const content = new Uint8Array(size + 7).map((_, i) => i * 31).subarray(3, size + 3)
    const [file] = resendAttachments(message({ ...pdf, content }))!.attachments as { content: string }[]
    expect(file!.content === Buffer.from(content).toString('base64')).toBe(true)
  }
})

describe('an adapter that was not given attachments', () => {
  const adapters = (fetchImpl: typeof fetch, client: unknown, store = makeInMemoryRecordStore<never>()): Record<string, MailAdapter> => ({
    resend: makeResendAdapter({ apiKey: 'key', fetchImpl }),
    ses: makeSesAdapter({ region: 'eu-west-1', client: client as never }),
    postmark: makePostmarkAdapter({ serverToken: 'token' }),
    brevo: makeBrevoAdapter({ apiKey: 'key', fetchImpl }),
    sendgrid: makeSendGridAdapter({ apiKey: 'key', fetchImpl }),
    capture: makeCaptureAdapter({ store: store as never }),
    fake: makeFakeMailAdapter(),
  })

  it.each(Object.keys(adapters(fetch, {})))('%s refuses files, so an email never goes out without them', async (name) => {
    const fetchImpl = vi.fn<typeof fetch>(), client = { send: vi.fn() }
    vi.stubGlobal('fetch', fetchImpl)
    try {
      // Typed like this, the compiler lets the files through.
      const mail: ReturnType<typeof createMail> = createMail(adapters(fetchImpl, client)[name]!)
      for (const attachments of [[pdf], pdf, 'invoice.pdf']) {
        const files = { ...message(), attachments } as MailMessage
        await expect(mail.send(files)).rejects.toMatchObject({ name: 'MailValidationError', field: 'attachments', message: 'attachments option is required' })
      }
    } finally { vi.unstubAllGlobals() }
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(client.send).not.toHaveBeenCalled()
  })

  it.each([[[]], [undefined], [null]])('sends a message whose attachments are %j', async (attachments) => {
    const adapter = makeFakeMailAdapter()
    await createMail(adapter).send({ ...message(), attachments } as never)
    expect((await adapter.store.list()).items).toHaveLength(1)
  })
})

describe('an adapter in plain JavaScript', () => {
  const adapters = (attachments: unknown, fetchImpl: typeof fetch, client: unknown) => {
    const option = { attachments } as never as object
    return {
      resend: makeResendAdapter({ apiKey: 'key', fetchImpl, ...option }),
      ses: makeSesAdapter({ region: 'eu-west-1', client: client as never, ...option }),
      postmark: makePostmarkAdapter({ serverToken: 'token', ...option }),
      brevo: makeBrevoAdapter({ apiKey: 'key', fetchImpl, ...option }),
      sendgrid: makeSendGridAdapter({ apiKey: 'key', fetchImpl, ...option }),
      capture: makeCaptureAdapter({ store: makeInMemoryRecordStore(), ...option }),
    } as Record<string, MailAdapter>
  }
  const parts = { ...everyProvider, capture: captureAttachments } as Record<string, unknown>
  /** Runs with answers that every adapter takes for a success, and says how many requests were made. */
  const during = async (run: (fetchImpl: typeof fetch, client: unknown) => Promise<void>) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ id: '1', messageId: '1', MessageID: '1', ErrorCode: 0 }),
      { headers: { 'content-type': 'application/json', 'x-message-id': '1' } }))
    const client = { send: vi.fn(async () => ({ MessageId: '1' })) }
    vi.stubGlobal('fetch', fetchImpl)
    try { await run(fetchImpl, client) } finally { vi.unstubAllGlobals() }
    return fetchImpl.mock.calls.length + client.send.mock.calls.length
  }

  it.each(Object.keys(parts))('%s with attachments: null sends plain emails and refuses files', async (name) => {
    const requests = await during(async (fetchImpl, client) => {
      const mail = createMail(adapters(null, fetchImpl, client)[name]!)
      await expect(mail.send({ ...message(), attachments: undefined } as MailMessage)).resolves.toMatchObject({ provider: name })
      await expect(mail.send(message(pdf) as MailMessage)).rejects.toMatchObject({ name: 'MailValidationError', field: 'attachments' })
    })
    expect(requests).toBe(name === 'capture' ? 0 : 1)
  })

  it.each(Object.keys(parts))('%s refuses files with the attachments of another provider, which would arrive without them', async (name) => {
    const requests = await during(async (fetchImpl, client) => {
      for (const [other, part] of Object.entries(parts)) {
        const sending = createMail(adapters(part, fetchImpl, client)[name]!).send(message(pdf) as MailMessage)
        if (other === name) await expect(sending).resolves.toMatchObject({ provider: name })
        else await expect(sending).rejects.toMatchObject({ name: 'MailValidationError', field: 'attachments', message: `these attachments are for ${other}` })
      }
    })
    expect(requests).toBe(name === 'capture' ? 0 : 1)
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
  await createMail(adapter).send(message({ ...pdf, contentType: 'image/png', contentId: 'scan' }))
  expect((await adapter.store.list()).items[0]!.record.attachments)
    .toEqual([{ filename: 'invoice.pdf', contentType: 'image/png', contentId: 'scan', content: btoa('%PDF-1.7') }])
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
