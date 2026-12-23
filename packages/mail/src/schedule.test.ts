import { OutboundFetchError } from '@openprim/util/outbound-fetch'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { brevoAttachments, resendAttachments, sendgridAttachments } from './attachments.js'
import type { MailMessage, MailMessageWithAttachments } from './index.js'
import * as schedule from './schedule.js'
import { makeBrevoScheduler, makeResendScheduler, makeSendGridScheduler, type MailScheduler } from './schedule.js'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const DAY = 86_400_000
const at = new Date('2026-12-24T09:00:00.250Z')
const message = { from: 'Shop <from@example.com>', to: 'to@example.com', subject: 'Reminder', text: 'Tomorrow at nine' }
const file = { filename: 'plan.pdf', contentType: 'application/pdf', content: new TextEncoder().encode('%PDF') }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
/** Answers in order, and keeps what was asked. */
function provider(...answers: (() => Response)[]) {
  const calls: { method: string; url: string; headers: Headers; body: Record<string, unknown> | undefined }[] = []
  const fetchImpl = (async (url, init) => {
    calls.push({ method: init!.method!, url: String(url), headers: new Headers(init!.headers), body: init!.body ? JSON.parse(String(init!.body)) : undefined })
    const answer = answers.shift()
    if (!answer) throw new Error('unexpected request')
    return answer()
  }) as typeof fetch
  return { fetchImpl, calls }
}
const accepted = {
  resend: [() => json({ id: 'resend-1' })],
  brevo: [() => json({ messageId: '<brevo-1@example.com>' }, 202)],
  sendgrid: [() => json({ batch_id: 'BatchOne' }, 201), () => new Response(null, { status: 202, headers: { 'x-message-id': 'sg-1' } })],
}
const make = {
  resend: (fetchImpl: typeof fetch) => makeResendScheduler({ apiKey: 'secret-key', fetchImpl, attachments: resendAttachments }),
  brevo: (fetchImpl: typeof fetch) => makeBrevoScheduler({ apiKey: 'secret-key', fetchImpl, attachments: brevoAttachments }),
  sendgrid: (fetchImpl: typeof fetch) => makeSendGridScheduler({ apiKey: 'secret-key', fetchImpl, attachments: sendgridAttachments }),
}
const providers = ['resend', 'brevo', 'sendgrid'] as const
const schedulers = (name: (typeof providers)[number], fetchImpl: typeof fetch) => make[name](fetchImpl) as MailScheduler<MailMessageWithAttachments>

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('the requests', () => {
  it('Resend', async () => {
    const { fetchImpl, calls } = provider(...accepted.resend, () => json({ object: 'email', id: 'resend-1' }))
    const later = makeResendScheduler({ apiKey: 'key', fetchImpl })
    const scheduled = await later.schedule({ ...message, idempotencyKey: 'reminder-7' }, at)
    expect(scheduled).toEqual({ id: 'resend-1', provider: 'resend', cancelId: 'resend-1' })
    await later.cancel(scheduled.cancelId)
    expect(calls.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      { method: 'POST', url: 'https://api.resend.com/emails', body: { ...message, to: ['to@example.com'], scheduled_at: '2026-12-24T09:00:00.250Z' } },
      { method: 'POST', url: 'https://api.resend.com/emails/resend-1/cancel', body: undefined },
    ])
    expect(calls[0]!.headers.get('idempotency-key')).toBe('reminder-7')
    expect(calls[1]!.headers.get('authorization')).toBe('Bearer key')
  })

  it('Brevo, with a key of the app: it cancels the email too, and a second try is no failure', async () => {
    const { fetchImpl, calls } = provider(...accepted.brevo, () => json({ code: 'duplicate_parameter', message: 'words' }, 400), () => new Response(null, { status: 204 }))
    const later = makeBrevoScheduler({ apiKey: 'key', fetchImpl })
    const reminder = { ...message, headers: { 'X-Order': '7' }, tags: { kind: 'reminder' }, idempotencyKey: 'reminder-7' }
    const first = await later.schedule(reminder, at)
    expect(first).toEqual({ id: '<brevo-1@example.com>', provider: 'brevo', cancelId: expect.stringMatching(UUID) })
    expect(calls[0]!.body).toMatchObject({ batchId: first.cancelId, headers: { 'X-Order': '7', idempotencyKey: first.cancelId }, tags: ['kind:reminder'] })
    expect(await later.schedule(reminder, at)).toEqual({ id: first.cancelId, provider: 'brevo', cancelId: first.cancelId, duplicate: true })
    await later.cancel(first.cancelId)
    expect(calls[2]!.url).toBe('https://api.brevo.com/v3/smtp/email/' + first.cancelId)
  })

  it('Brevo, which cancels by an ID that we choose, so its answer does not have to have one', async () => {
    const { fetchImpl, calls } = provider(() => json({}, 202), () => new Response(null, { status: 204 }))
    const later = makeBrevoScheduler({ apiKey: 'key', fetchImpl })
    const { id, cancelId } = await later.schedule(message, at)
    expect(cancelId).toMatch(UUID)
    expect(id).toBe(cancelId)
    await later.cancel(cancelId)
    expect(calls.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      { method: 'POST', url: 'https://api.brevo.com/v3/smtp/email', body: {
        sender: { name: 'Shop', email: 'from@example.com' }, to: [{ email: 'to@example.com' }], subject: 'Reminder', textContent: 'Tomorrow at nine',
        scheduledAt: '2026-12-24T09:00:00.250Z', batchId: cancelId } },
      { method: 'DELETE', url: 'https://api.brevo.com/v3/smtp/email/' + cancelId, body: undefined },
    ])
    expect(calls.map(({ headers }) => headers.get('api-key'))).toEqual(['key', 'key'])
  })

  it('SendGrid, which needs a batch ID first and counts in whole seconds, rounded up so the email is never early', async () => {
    const { fetchImpl, calls } = provider(...accepted.sendgrid, () => json({ batch_id: 'BatchOne', status: 'cancel' }, 201))
    const later = makeSendGridScheduler({ apiKey: 'key', fetchImpl })
    const scheduled = await later.schedule(message, at)
    expect(scheduled).toEqual({ id: 'sg-1', provider: 'sendgrid', cancelId: 'BatchOne' })
    await later.cancel(scheduled.cancelId)
    expect(calls.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      { method: 'POST', url: 'https://api.sendgrid.com/v3/mail/batch', body: undefined },
      { method: 'POST', url: 'https://api.sendgrid.com/v3/mail/send', body: {
        personalizations: [{ to: [{ email: 'to@example.com' }] }], from: { name: 'Shop', email: 'from@example.com' }, subject: 'Reminder',
        content: [{ type: 'text/plain', value: 'Tomorrow at nine' }], send_at: Date.parse('2026-12-24T09:00:01Z') / 1000, batch_id: 'BatchOne' } },
      { method: 'POST', url: 'https://api.sendgrid.com/v3/user/scheduled_sends', body: { batch_id: 'BatchOne', status: 'cancel' } },
    ])
    expect(calls.map(({ headers }) => headers.get('authorization'))).toEqual(['Bearer key', 'Bearer key', 'Bearer key'])
  })

  it.each(providers)('%s schedules an email with files', async (name) => {
    const { fetchImpl, calls } = provider(...accepted[name])
    await schedulers(name, fetchImpl).schedule({ ...message, attachments: [file] }, at)
    const body = calls.at(-1)!.body!
    expect(body.attachments ?? body.attachment).toEqual([expect.objectContaining({ content: btoa('%PDF') })])
    expect(body.scheduled_at ?? body.scheduledAt ?? body.send_at).toBeDefined()
  })
})

describe.each(providers)('%s refuses before anything is sent', (name) => {
  const refused = async (msg: unknown, when: unknown) => {
    const { fetchImpl, calls } = provider()
    const error: unknown = await schedulers(name, fetchImpl).schedule(msg as never, when as never).then(() => undefined, (reason: unknown) => reason)
    expect(calls).toEqual([])
    return error
  }
  const days = name === 'resend' ? 30 : 3

  it.each([
    ['a time that has passed', new Date(NOW - 1000)],
    ['now', new Date(NOW)],
    ['a time further ahead than it takes', new Date(NOW + days * DAY + 1)],
    ['a date that is none', new Date('tomorrow')],
    ['a text', '2026-12-24T09:00:00Z'],
    ['a number', NOW + DAY],
    ['no time', undefined],
  ])('%s', async (_, when) => {
    expect(await refused(message, when)).toMatchObject({ name: 'MailValidationError', field: 'at', message: `${name} takes a time in the next ${days} days` })
  })

  it('a message that is not right, without repeating the address', async () => {
    const error = await refused({ ...message, to: 'private address' }, at)
    expect(error).toMatchObject({ name: 'MailValidationError', field: 'to', message: 'invalid address in to' })
    expect(await refused({ ...message, to: undefined }, at)).toMatchObject({ field: 'to', message: 'to is required' })
    expect(await refused({ ...message, to: [] }, at)).toMatchObject({ field: 'to' })
    expect(await refused({ ...message, attachments: [{ ...file, filename: 'a/b' }] }, at)).toMatchObject({ field: 'attachments[0].filename' })
  })

  it('a cancelId that is none', async () => {
    const { fetchImpl, calls } = provider()
    for (const id of ['', '../emails', 'a/b', 'a?b', 'a b', undefined]) {
      await expect(schedulers(name, fetchImpl).cancel(id as never)).rejects.toMatchObject({ name: 'MailValidationError', field: 'cancelId' })
    }
    expect(calls).toEqual([])
  })
})

it('files without the attachments option are refused, not left out', async () => {
  const { fetchImpl, calls } = provider()
  await expect(makeResendScheduler({ apiKey: 'key', fetchImpl }).schedule({ ...message, attachments: [file] } as never, at))
    .rejects.toMatchObject({ name: 'MailValidationError', field: 'attachments' })
  expect(calls).toEqual([])
})

it.each(providers)('%s refuses the attachments of another provider, and takes null for none', async (name) => {
  const factory = { resend: makeResendScheduler, brevo: makeBrevoScheduler, sendgrid: makeSendGridScheduler }[name] as (config: unknown) => MailScheduler<MailMessageWithAttachments>
  const { fetchImpl, calls } = provider(...accepted[name])
  const wrong = name === 'resend' ? sendgridAttachments : resendAttachments
  await expect(factory({ apiKey: 'key', fetchImpl, attachments: wrong }).schedule({ ...message, attachments: [file] }, at))
    .rejects.toMatchObject({ name: 'MailValidationError', field: 'attachments' })
  await expect(factory({ apiKey: 'key', fetchImpl, attachments: null }).schedule({ ...message, attachments: [file] }, at))
    .rejects.toMatchObject({ name: 'MailValidationError', field: 'attachments' })
  expect(calls).toEqual([])
  await expect(factory({ apiKey: 'key', fetchImpl, attachments: null }).schedule(message, at)).resolves.toMatchObject({ provider: name })
})

describe.each(providers)('when %s says no', (name) => {
  const quoted = () => json({ message: 'private to@example.com secret-key', errors: [{ message: 'private to@example.com secret-key' }] }, 422)
  const failure = async (run: Promise<unknown>) => {
    const error = await run.then(() => undefined, (reason: unknown) => reason) as Error & { cause?: unknown }
    expect(error.message).not.toMatch(/private|@|secret/)
    return error
  }

  it('to an email, its words are in the cause and not in the message', async () => {
    const answers = name === 'sendgrid' ? [accepted.sendgrid[0]!, quoted] : [quoted]
    const { fetchImpl } = provider(...answers)
    const error = await failure(schedulers(name, fetchImpl).schedule(message, at))
    expect(error).toMatchObject({ name: 'MailProviderError', provider: name, retryable: false, cause: { status: 422 } })
    // The adapter for Resend never reads them, and it is what schedules there.
    if (name !== 'resend') expect(JSON.stringify(error.cause)).toContain('private')
  })

  it('to cancelling, the app hears it, because the email still goes out', async () => {
    const { fetchImpl } = provider(quoted)
    const error = await failure(schedulers(name, fetchImpl).cancel('abc-1'))
    expect(error).toMatchObject({ name: 'MailProviderError', provider: name, message: `${name} request failed (422)`, retryable: false, cause: { status: 422 } })
    expect(JSON.stringify(error.cause)).toContain('private')
  })

  it('because of too many requests, the error says when to try again', async () => {
    const waits = { resend: { 'retry-after': '30' }, brevo: { 'x-sib-ratelimit-reset': '30' }, sendgrid: { 'x-ratelimit-reset': String(NOW / 1000 + 30) } }
    const busy = () => json({ message: 'slow down' }, 429, waits[name])
    const { fetchImpl } = provider(busy, busy)
    expect(await failure(schedulers(name, fetchImpl).schedule(message, at))).toMatchObject({ retryable: true, retryAfterMs: 30_000 })
    expect(await failure(schedulers(name, fetchImpl).cancel('abc-1'))).toMatchObject({ retryable: true, retryAfterMs: 30_000 })
  })

  it('by not answering, trying again makes sense', async () => {
    const { fetchImpl } = provider()
    expect(await failure(schedulers(name, fetchImpl).schedule(message, at))).toMatchObject({ name: 'MailProviderError', provider: name, retryable: true })
    expect(await failure(schedulers(name, fetchImpl).cancel('abc-1'))).toMatchObject({ name: 'MailProviderError', provider: name, retryable: true })
  })

  it('is no reason to try again when the request can not be sent', async () => {
    const fetchImpl = (async () => { throw new OutboundFetchError('invalid_request') }) as typeof fetch
    await expect(schedulers('resend', fetchImpl).schedule(message, at)).rejects.toMatchObject({ name: 'MailProviderError', retryable: false })
  })

  it('and a request that can not be sent is not tried again', async () => {
    const fetchImpl = (async () => { throw new OutboundFetchError('invalid_request') }) as typeof fetch
    expect(await failure(schedulers(name, fetchImpl).cancel('abc-1'))).toMatchObject({ name: 'MailProviderError', message: `${name} request failed`, retryable: false })
  })

  it('with a redirect, the key is not sent there', async () => {
    const { fetchImpl, calls } = provider(() => new Response(null, { status: 307, headers: { location: 'https://redirect-target.invalid/' } }))
    expect(await failure(schedulers(name, fetchImpl).cancel('abc-1'))).toMatchObject({ retryable: false, cause: { status: 307 } })
    expect(calls).toHaveLength(1)
  })
})

it('SendGrid sends nothing when it gives no usable batch ID, because the email could not be cancelled', async () => {
  for (const answer of [() => json({}, 201), () => json({ batch_id: 'a/b' }, 201), () => new Response('no', { status: 201 })]) {
    const { fetchImpl, calls } = provider(answer)
    await expect(makeSendGridScheduler({ apiKey: 'key', fetchImpl }).schedule(message, at)).rejects.toMatchObject({ name: 'MailProviderError', retryable: true })
    expect(calls).toHaveLength(1)
  }
})

it('SendGrid may confirm without a text that it cancelled', async () => {
  const { fetchImpl, calls } = provider(() => new Response(null, { status: 201 }))
  await expect(makeSendGridScheduler({ apiKey: 'key', fetchImpl }).cancel('BatchOne')).resolves.toBeUndefined()
  expect(calls).toHaveLength(1)
})

it('SendGrid must not say that it did something else', async () => {
  const { fetchImpl } = provider(() => json({ batch_id: 'BatchOne', status: 'pause' }, 201))
  await expect(makeSendGridScheduler({ apiKey: 'key', fetchImpl }).cancel('BatchOne')).rejects.toMatchObject({ name: 'MailProviderError' })
})

it.each(providers)('%s wants a key', (name) => {
  const { fetchImpl } = provider()
  const factory = { resend: makeResendScheduler, brevo: makeBrevoScheduler, sendgrid: makeSendGridScheduler }[name] as (config: unknown) => unknown
  for (const apiKey of ['', undefined, 'a\nb']) expect(() => factory({ apiKey, fetchImpl })).toThrow(expect.objectContaining({ name: 'MailValidationError', field: 'apiKey' }))
})

describe('types', () => {
  it('only the providers that can schedule are here', () => {
    expect(Object.keys(schedule).sort()).toEqual(['makeBrevoScheduler', 'makeResendScheduler', 'makeSendGridScheduler'])
  })

  it('files need the attachments option', () => {
    const plain = makeResendScheduler({ apiKey: 'key' })
    expectTypeOf<MailMessage>().toExtend<Parameters<typeof plain.schedule>[0]>()
    expectTypeOf<MailMessageWithAttachments>().not.toExtend<Parameters<typeof plain.schedule>[0]>()
    const able = makeResendScheduler({ apiKey: 'key', attachments: resendAttachments })
    expectTypeOf<MailMessageWithAttachments>().toExtend<Parameters<typeof able.schedule>[0]>()
  })
})
