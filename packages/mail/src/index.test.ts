import { describe, it, expect, vi } from 'vitest'
import {
  createMail,
  MailProviderError,
  MailValidationError,
  render,
  renderHtml,
  validateMessage,
  type MailAdapter,
  type MailMessage,
  type MailResult,
} from './index.js'

function validMessage(overrides: Partial<MailMessage> = {}): MailMessage {
  return {
    from: 'sender@example.com',
    to: 'recipient@example.com',
    subject: 'Hello',
    text: 'Hi there',
    ...overrides,
  }
}

it('validateMessage rejects malformed addresses and missing html|text; accepts valid input', () => {
  expect(() =>
    validateMessage(validMessage({ from: 'not-an-email' })),
  ).toThrow(MailValidationError)
  expect(() =>
    validateMessage(validMessage({ to: 'also-bad' })),
  ).toThrow(MailValidationError)
  expect(() =>
    validateMessage(validMessage({ html: undefined, text: undefined })),
  ).toThrow(MailValidationError)
  expect(() => validateMessage(validMessage())).not.toThrow()
  expect(() =>
    validateMessage(
      validMessage({
        from: 'Sender <sender@example.com>',
        to: ['a@example.com', 'b@example.com'],
        html: '<p>Hi</p>',
        text: undefined,
      }),
    ),
  ).not.toThrow()
})

describe('nothing in a message becomes a header or a recipient of its own', () => {
  const refused = async (overrides: Partial<MailMessage>, field: string) => {
    const send = vi.fn()
    await expect(createMail({ send }).send(validMessage(overrides))).rejects.toMatchObject({ name: 'MailValidationError', field })
    expect(send).not.toHaveBeenCalled()
  }

  it.each(['\r\n', '\n', '\r'])('refuses the line break %j', async (br) => {
    await refused({ subject: `Hello${br}Bcc: other@example.com` }, 'subject')
    await refused({ subject: `Hello${br}` }, 'subject')
    await refused({ from: `Shop${br}Bcc: other@example.com${br} <shop@example.com>` }, 'from')
    await refused({ to: `Ada${br}X: y <ada@example.com>` }, 'to')
    await refused({ to: ['ada@example.com', `bob@example.com${br}`] }, 'to')
    await refused({ replyTo: `Ada${br} <ada@example.com>` }, 'replyTo')
    await refused({ headers: { 'X-Order': `1${br}Bcc: other@example.com` } }, 'headers')
    await refused({ headers: { [`X-Order${br}Bcc`]: 'other@example.com' } }, 'headers')
  })

  it.each(['X-Order: 1', 'X Order', '', 'X-Bestellung-für'])('refuses the header name %j', async (name) => {
    await refused({ headers: { [name]: '1' } }, 'headers')
  })

  it.each([
    'other@example.com, Ada <ada@example.com>',
    '"other@example.com, Ada" <ada@example.com>',
    'other@example.com; Ada <ada@example.com>',
    'Ada, other@example.com <ada@example.com>',
    'other@example.com,ada@example.com',
    '<other@example.com>, Ada <ada@example.com>',
    'Ada <ada@example.com>, other@example.com',
    'Ada <ada@example.com> <other@example.com>',
    // What follows an open comment or quote is read as part of it, and the address in front of it is the one that is left.
    'other@example.com (<ada@example.com>',
    'other@example.com ((Ada) <ada@example.com>',
    'other@example.com (Ada) ( <ada@example.com>',
    'other@example.com "<ada@example.com>',
    'other@example.com "Ada" " <ada@example.com>',
    'other@example.com (")" <ada@example.com>',
    'other@example.com \\<ada@example.com>',
    '"other@example.com \\" <ada@example.com>',
  ])('refuses two addresses in one: %s', async (address) => {
    for (const field of ['from', 'to', 'cc', 'bcc', 'replyTo'] as const) await refused({ [field]: address }, field)
    await refused({ to: ['bob@example.com', address] }, 'to')
  })

  it.each([
    'ada@example.com',
    ' ada@example.com ',
    '<ada@example.com>',
    'Ada Lovelace <ada@example.com>',
    'Lovelace, Ada <ada@example.com>',
    '"Lovelace, Ada" <ada@example.com>',
    'Example Shop, Inc. <shop@example.com>',
    'ada@example.com <ada@example.com>',
    'Ada @ Example <ada@example.com>',
    'עדה <ada@example.com>',
    'Ada -> you <ada@example.com>',
    'Acme, Inc. <ada@example.com>',
    'Martin King, Jr. <ada@example.com>',
    'Smith & Sons, Ltd. <ada@example.com>',
    'Ada; Bob <ada@example.com>',
    "Conan O'Brien <o'brien@example.com>",
    'Ada <ada+news@example.com>',
    'ada+a.b_c-d@example.co.uk',
    'Ada "Countess" Lovelace <ada@example.com>',
    'Ada 6" Lovelace <ada@example.com>',
    'Ada (Sales) <ada@example.com>',
    'Ada :( <ada@example.com>',
    'Ada \\ Bob <ada@example.com>',
    'עדה לאבלייס <ada@example.com>',
    'عدة، ل <ada@example.com>',
    '李小龙 <ada@example.com>',
    '李，小 <ada@example.com>',
    'Ada 🚀 <ada@example.com>',
    '"ada@example.com" <ada@example.com>',
    "'ada@example.com' <ada@example.com>",
    'ada@example.com via Acme <ada@example.com>',
    'Ada (ada@work.example) <ada@example.com>',
    'Ada "@ada" Lovelace <ada@example.com>',
    'Ada <ada@example.com> ',
  ])('takes %j as before', (address) => {
    expect(() => validateMessage(validMessage({ from: address, to: address, cc: [address], replyTo: address }))).not.toThrow()
  })

  it('takes tabs, other languages and the headers for unsubscribing', () => {
    expect(() => validateMessage(validMessage({
      subject: 'שלום\tAda, 50% off: "today"',
      headers: { 'List-Unsubscribe': '<https://example.com/u?a=1>, <mailto:u@example.com>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'X-Size': 'Größe' },
    }))).not.toThrow()
  })
})

it('createMail validates then delegates; idempotencyKey passes through unchanged', async () => {
  let captured: MailMessage | undefined
  const fake: MailAdapter = {
    async send(msg) {
      captured = msg
      return { id: 'msg-1', provider: 'fake' }
    },
  }

  const mail = createMail(fake)
  const msg = validMessage({ idempotencyKey: 'idem-abc', html: '<p>x</p>' })
  const result = await mail.send(msg)

  expect(result).toEqual({ id: 'msg-1', provider: 'fake' })
  expect(captured).toEqual(msg)
  expect(captured?.idempotencyKey).toBe('idem-abc')
})

it('injected retry hook runs on transient adapter failure; MailValidationError is terminal', async () => {
  let attempts = 0
  const flaky: MailAdapter = {
    async send() {
      attempts += 1
      if (attempts === 1) {
        throw new MailProviderError('rate limited', 'fake', true)
      }
      return { id: 'msg-2', provider: 'fake' }
    },
  }

  const retry = vi.fn(async (attempt: () => Promise<MailResult>) => {
    try {
      return await attempt()
    } catch (err) {
      if (err instanceof MailProviderError && err.retryable) {
        return attempt()
      }
      throw err
    }
  })

  const mail = createMail(flaky, { retry })
  const result = await mail.send(validMessage())
  expect(result.id).toBe('msg-2')
  expect(retry).toHaveBeenCalledOnce()
  expect(attempts).toBe(2)

  const strict = createMail(flaky, { retry })
  await expect(
    strict.send(validMessage({ from: 'bad-address' })),
  ).rejects.toBeInstanceOf(MailValidationError)
  expect(retry).toHaveBeenCalledOnce()
})

it('render interpolates {{key}} and leaves missing keys blank', () => {
  expect(render('Hi {{name}}', { name: 'A' })).toBe('Hi A')
  expect(render('Hi {{name}}', {})).toBe('Hi ')
})

it('renderHtml escapes interpolated values for HTML bodies; render leaves them as is', () => {
  expect(renderHtml('<p>{{n}}</p>', { n: '<b>x</b>' })).toBe('<p>&lt;b&gt;x&lt;/b&gt;</p>')
  expect(render('{{n}}', { n: '<b>x</b>' })).toBe('<b>x</b>')
})
