import { makeResendAdapter, type ResendAdapterConfig } from './resend.js'
import { makeSendGridAdapter, type SendGridAdapterConfig } from './sendgrid.js'
import type { BrevoAdapterConfig } from './brevo.js'
import { toBrevoBody } from './brevo-body.js'
import { refuseFiles } from './files.js'
import {
  MailProviderError,
  MailValidationError,
  type AttachmentSupport,
  type MailMessage,
  type MailResult,
  type PlainMailMessage,
} from './index.js'
import { checkApiKey, checkMessage, invalidResponse, isId, request } from './request.js'

export type ScheduledMail = MailResult & {
  /** What `cancel` takes. */
  cancelId: string
}

export type MailScheduler<M extends MailMessage = PlainMailMessage> = {
  /** Hands the email to the provider now, and the provider sends it at the time you give. */
  schedule(msg: M, at: Date): Promise<ScheduledMail>
  /** Resolves once the provider has cancelled. When it rejects, expect the email to go out. */
  cancel(cancelId: string): Promise<void>
}

const DAY_MS = 86_400_000
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type Fields = Record<string, unknown> | undefined

/** What every provider has in common: nothing leaves before the message, its files and the time are right. */
function makeScheduler<Provider extends string, M extends MailMessage>(
  { provider, days, attachments }: { provider: Provider; days: number; attachments: AttachmentSupport<Provider, M> | undefined },
  schedule: (msg: M, at: Date, files: Fields) => Promise<ScheduledMail>,
  cancel: (cancelId: string) => Promise<void>,
): MailScheduler<M> {
  return {
    async schedule(msg, at) {
      checkMessage(msg)
      const files = (attachments ?? refuseFiles)(msg, provider)
      const wait = ((at as Partial<Date> | undefined)?.getTime?.() ?? NaN) - Date.now()
      // A provider sends an email at once when its time has passed.
      if (!(wait > 0 && wait <= days * DAY_MS)) throw new MailValidationError(`${provider} takes a time in the next ${days} days`, 'at')
      return schedule(msg, at, files)
    },
    async cancel(cancelId) {
      if (!isId(cancelId)) throw new MailValidationError('invalid cancelId', 'cancelId')
      await cancel(cancelId)
    },
  }
}

/** Up to 30 days ahead. */
export function makeResendScheduler<M extends MailMessage = PlainMailMessage>(
  { apiKey, fetchImpl, attachments }: ResendAdapterConfig<M>,
): MailScheduler<M> {
  checkApiKey('resend', apiKey)
  return makeScheduler({ provider: 'resend', days: 30, attachments }, async (msg, at, files) => {
    const adapter = makeResendAdapter<M>({ apiKey, fetchImpl, attachments: () => ({ ...files, scheduled_at: at.toISOString() }) })
    const sent = await adapter.send(msg)
    return { ...sent, cancelId: sent.id }
  }, async (cancelId) => {
    await request('resend', `https://api.resend.com/emails/${cancelId}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}` } }, fetchImpl)
  })
}

/**
 * Up to 72 hours ahead. Brevo wants a UUID as idempotencyKey, version 4. It is the cancelId too, so a second try gives the
 * same one back.
 */
export function makeBrevoScheduler<M extends MailMessage = PlainMailMessage>(
  { apiKey, fetchImpl, attachments }: BrevoAdapterConfig<M>,
): MailScheduler<M> {
  checkApiKey('brevo', apiKey)
  const url = 'https://api.brevo.com/v3/smtp/email'
  const headers = { 'api-key': apiKey }
  return makeScheduler({ provider: 'brevo', days: 3, attachments }, async (msg, at, files) => {
    const { idempotencyKey } = msg
    if (idempotencyKey !== undefined && !UUID_V4.test(idempotencyKey)) throw new MailValidationError('brevo takes a version 4 UUID as idempotencyKey', 'idempotencyKey')
    const batchId = idempotencyKey ?? crypto.randomUUID()
    const body = { ...toBrevoBody(msg), ...files, scheduledAt: at.toISOString(), batchId }
    if (idempotencyKey !== undefined) body.headers = { ...body.headers, idempotencyKey }
    const answer = await request('brevo', url, { method: 'POST', headers, body }, fetchImpl) as { messageId?: unknown } | null | undefined
    // The email is scheduled by now, and Brevo says that its answer may come without a message ID.
    return { id: typeof answer?.messageId === 'string' ? answer.messageId : batchId, provider: 'brevo', cancelId: batchId }
  }, async (cancelId) => {
    await request('brevo', `${url}/${cancelId}`, { method: 'DELETE', headers }, fetchImpl)
  })
}

/** Up to 72 hours ahead, and cancelling works until 10 minutes before. */
export function makeSendGridScheduler<M extends MailMessage = PlainMailMessage>(
  { apiKey, fetchImpl, attachments }: SendGridAdapterConfig<M>,
): MailScheduler<M> {
  checkApiKey('sendgrid', apiKey)
  const post = async (path: string, body?: unknown) =>
    await request('sendgrid', `https://api.sendgrid.com/v3/${path}`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body }, fetchImpl) as
      { batch_id?: unknown; status?: unknown } | null | undefined
  return makeScheduler({ provider: 'sendgrid', days: 3, attachments }, async (msg, at, files) => {
    const cancelId = (await post('mail/batch'))?.batch_id
    if (!isId(cancelId)) throw invalidResponse('sendgrid')
    const adapter = makeSendGridAdapter<M>({
      apiKey, fetchImpl, attachments: () => ({ ...files, send_at: Math.ceil(at.getTime() / 1000), batch_id: cancelId }),
    })
    try {
      return { ...await adapter.send(msg), cancelId }
    } catch (error) {
      // The adapter's own error repeats SendGrid's answer, which can quote the message.
      const { retryable, cause } = error as MailProviderError
      const status = (cause as { status?: unknown } | undefined)?.status
      throw new MailProviderError('sendgrid request failed', 'sendgrid', retryable === true, typeof status === 'number' ? { status } : undefined)
    }
  }, async (cancelId) => {
    if ((await post('user/scheduled_sends', { batch_id: cancelId, status: 'cancel' }))?.status !== 'cancel') throw invalidResponse('sendgrid')
  })
}
