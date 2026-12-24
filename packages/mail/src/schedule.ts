import { resend, type ResendOptions } from './resend.js'
import { sendgrid, type SendGridOptions } from './sendgrid.js'
import type { BrevoOptions } from './brevo.js'
import { toBrevoBody } from './brevo-body.js'
import { brevoKey } from './brevo-key.js'
import { refuseFiles } from './files.js'
import {
  MailValidationError,
  type AttachmentSupport,
  type MailProviderError,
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
export function resendScheduler<M extends MailMessage = PlainMailMessage>(
  apiKey: string, { fetch, attachments }: Pick<ResendOptions<M>, 'fetch' | 'attachments'> = {},
): MailScheduler<M> {
  checkApiKey('resend', apiKey)
  return makeScheduler({ provider: 'resend', days: 30, attachments }, async (msg, at, files) => {
    const adapter = resend<M>(apiKey, { fetch, attachments: () => ({ ...files, scheduled_at: at.toISOString() }) })
    const sent = await adapter.send(msg)
    return { ...sent, cancelId: sent.id }
  }, async (cancelId) => {
    await request('resend', `https://api.resend.com/emails/${cancelId}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}` } }, fetch)
  })
}

/**
 * Up to 72 hours ahead. The cancelId is the idempotencyKey as Brevo gets it, so a second try gives the same one back.
 */
export function brevoScheduler<M extends MailMessage = PlainMailMessage>(
  apiKey: string, { fetch, attachments }: Pick<BrevoOptions<M>, 'fetch' | 'attachments'> = {},
): MailScheduler<M> {
  checkApiKey('brevo', apiKey)
  const url = 'https://api.brevo.com/v3/smtp/email'
  const headers = { 'api-key': apiKey }
  return makeScheduler({ provider: 'brevo', days: 3, attachments }, async (msg, at, files) => {
    const key = msg.idempotencyKey && await brevoKey(msg.idempotencyKey)
    const batchId = key || crypto.randomUUID()
    const body = { ...toBrevoBody(msg, key), ...files, scheduledAt: at.toISOString(), batchId }
    let answer: { messageId?: unknown } | null | undefined
    try {
      answer = await request('brevo', url, { method: 'POST', headers, body }, fetch) as typeof answer
    } catch (error) {
      // A key that Brevo has had in the last 30 minutes. It doesn't process the request, and the cancelId is the same.
      if (!key || ((error as MailProviderError).cause as { code?: unknown } | undefined)?.code !== 'duplicate_parameter') throw error
      return { id: key, provider: 'brevo', cancelId: key, duplicate: true }
    }
    // The email is scheduled by now, and Brevo says that its answer may come without a message ID.
    return { id: typeof answer?.messageId === 'string' ? answer.messageId : batchId, provider: 'brevo', cancelId: batchId }
  }, async (cancelId) => {
    await request('brevo', `${url}/${cancelId}`, { method: 'DELETE', headers }, fetch)
  })
}

/** Up to 72 hours ahead, and cancelling works until 10 minutes before. */
export function sendgridScheduler<M extends MailMessage = PlainMailMessage>(
  apiKey: string, { fetch, attachments }: Pick<SendGridOptions<M>, 'fetch' | 'attachments'> = {},
): MailScheduler<M> {
  checkApiKey('sendgrid', apiKey)
  const post = async (path: string, body?: unknown) =>
    await request('sendgrid', `https://api.sendgrid.com/v3/${path}`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body }, fetch) as
      { batch_id?: unknown; status?: unknown } | null | undefined
  return makeScheduler({ provider: 'sendgrid', days: 3, attachments }, async (msg, at, files) => {
    const cancelId = (await post('mail/batch'))?.batch_id
    if (!isId(cancelId)) throw invalidResponse('sendgrid')
    const adapter = sendgrid<M>(apiKey, {
      fetch,
      attachments: () => ({ ...files, send_at: Math.ceil(at.getTime() / 1000), batch_id: cancelId }),
    })
    return { ...await adapter.send(msg), cancelId }
  }, async (cancelId) => {
    // SendGrid's reference shows an answer with the status, and its guide says that there is none.
    const { status = 'cancel' } = (await post('user/scheduled_sends', { batch_id: cancelId, status: 'cancel' })) ?? {}
    if (status !== 'cancel') throw invalidResponse('sendgrid')
  })
}
