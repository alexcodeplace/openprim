import { createMail, validateMessage, type MailAdapter, type MailMessage } from '@openprim/mail'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { sendMail, type MailSender } from './mail.js'

const good = { from: 'noreply@example.com', to: 'ann@example.com', subject: 'Your code', text: '123456' }

describe('sendMail', () => {
  it('takes an adapter of @openprim/mail and createMail as they are', () => {
    expectTypeOf<MailAdapter>().toExtend<MailSender>()
    expectTypeOf<ReturnType<typeof createMail>>().toExtend<MailSender>()
    expectTypeOf<Parameters<MailSender['send']>[0]>().toExtend<MailMessage>()
  })

  it.each([
    {},
    { from: 'Shop <noreply@example.com>' },
    { from: '"Shop, Ltd" <noreply@example.com>' },
    { from: '"Ann @ Shop" <noreply@example.com>' },
    { from: 'NoReply@Example.com' },
    { from: 'noreply@localhost' },
  ])('sends %j', async (part) => {
    const message = { ...good, ...part }
    const send = vi.fn(async () => {})
    expect(() => validateMessage(message)).not.toThrow()
    await sendMail({ send }, message)
    expect(send).toHaveBeenCalledExactlyOnceWith(message)
  })

  it.each([
    ['from', { from: '' }],
    ['from', { from: undefined as unknown as string }],
    ['from', { from: 'Shop' }],
    ['from', { from: 'noreply@example.com\r\nBcc: other@example.com' }],
    ['from', { from: 'Shop\nBcc: other@example.com <noreply@example.com>' }],
    ['from', { from: 'noreply@example.com\n' }],
    ['from', { from: 'a@example.com, b@example.com' }],
    ['from', { from: 'other@example.com, Shop <noreply@example.com>' }],
    ['from', { from: '"other@example.com <noreply@example.com>' }],
    ['to', { to: '' }],
    ['to', { to: 'ann@example..com' }],
    ['to', { to: 'ann\0@example.com' }],
    ['to', { to: 'ann@example.com\nBcc: other@example.com' }],
    ['subject', { subject: ' ' }],
    ['subject', { subject: 'Your code\r\nBcc: other@example.com' }],
    ['subject', { subject: 'Your code\n' }],
    ['text', { text: '' }],
  ])('refuses a wrong %s before anything is sent, as createMail does: %j', async (field, part) => {
    const message = { ...good, ...part }
    const send = vi.fn(async () => {})
    expect(() => validateMessage(message)).toThrow(expect.objectContaining({ name: 'MailValidationError' }))
    await expect(sendMail({ send }, message)).rejects.toMatchObject({ name: 'MailValidationError', field })
    expect(send).not.toHaveBeenCalled()
  })
})
