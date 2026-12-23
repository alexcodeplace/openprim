import { isOutboundFetchError, outboundFetch, readBoundedText, remainingMs } from '@openprim/util/outbound-fetch'
import { refuseFiles } from './files.js'
import {
  MailProviderError,
  MailValidationError,
  type AttachmentSupport,
  type MailAdapter,
  type MailMessage,
  type MailResult,
  type PlainMailMessage,
} from './index.js'

export type ResendAdapterConfig<M extends MailMessage = PlainMailMessage> = {
  apiKey: string
  fetchImpl?: typeof fetch
  /** `resendAttachments` from `@openprim/mail/attachments`. */
  attachments?: AttachmentSupport<'resend', M>
}

function toList(value: string | string[]): string[] {
  return Array.isArray(value) ? value : [value]
}

function toResendPayload(msg: MailMessage) {
  const base = {
    from: msg.from,
    to: toList(msg.to),
    cc: msg.cc ? toList(msg.cc) : undefined,
    bcc: msg.bcc ? toList(msg.bcc) : undefined,
    subject: msg.subject,
    headers: msg.headers,
    reply_to: msg.replyTo,
    tags: msg.tags
      ? Object.entries(msg.tags).map(([name, value]) => ({ name, value }))
      : undefined,
  }

  if (msg.html) {
    return { ...base, html: msg.html, text: msg.text }
  }
  return { ...base, text: msg.text }
}

const MAX_RESPONSE_BYTES = 65536
/** One send's budget: the request and the reading of Resend's answer. Up to 40 MB of files need longer to upload. */
const SEND_BUDGET_MS = 15000
const FILES_BUDGET_MS = 60000
function invalidResponse(): never { throw new MailProviderError('resend invalid response', 'resend', true) }
async function acknowledgment(response: Response, timeoutMs: number): Promise<MailResult> {
  const declared = response.headers.get('content-length')
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
    || (declared !== null && (!/^[0-9]{1,6}$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)) || !response.body) {
    await response.body?.cancel().catch(() => undefined)
    return invalidResponse()
  }
  try {
    // Bounded in size and in time: the rest of the send's budget (the request's deadline ends when the response arrives).
    const data: unknown = JSON.parse(await readBoundedText(response, { maxBytes: MAX_RESPONSE_BYTES, timeoutMs }))
    if (!data || typeof data !== 'object' || Array.isArray(data)) invalidResponse()
    const id = (data as Record<string, unknown>).id
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,255}$/.test(id)) invalidResponse()
    return { id, provider: 'resend' }
  } catch { return invalidResponse() }
}

/** Original message mapping over one explicit provider request, without SDK logging or ambient routing. */
export function makeResendAdapter<M extends MailMessage = PlainMailMessage>(config: ResendAdapterConfig<M>): MailAdapter<M> {
  const { apiKey, attachments, fetchImpl: fetcher = globalThis.fetch } = config ?? {} as ResendAdapterConfig<M>
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(apiKey)) throw new MailValidationError('Invalid Resend configuration', 'apiKey')
  if (typeof fetcher !== 'function') throw new MailValidationError('Invalid Resend configuration', 'fetchImpl')
  return {
    async send(msg: M): Promise<MailResult> {
      const files = (attachments ?? refuseFiles)(msg, 'resend'), budgetMs = files ? FILES_BUDGET_MS : SEND_BUDGET_MS
      let body: string, originalKey: unknown
      try {
        body = JSON.stringify({ ...toResendPayload(msg), ...files })
        originalKey = msg.idempotencyKey
      } catch { throw new MailValidationError('Invalid mail message', 'message') }
      if (originalKey !== undefined && (typeof originalKey !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(originalKey))) {
        throw new MailValidationError('Invalid original delivery key', 'idempotencyKey')
      }
      const started = Date.now()
      let response: Response
      try {
        // @openprim/util/outbound-fetch: redirect 'manual' (Workers refuse 'error'); a redirect is refused, never followed.
        response = await outboundFetch('https://api.resend.com/emails', { method: 'POST', credentials: 'omit', cache: 'no-store',
          headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json', accept: 'application/json',
            ...(originalKey === undefined ? {} : { 'Idempotency-Key': originalKey }) }, body }, { fetch: fetcher, timeoutMs: budgetMs })
      } catch (error) {
        if (isOutboundFetchError(error) && error.code === 'redirect') throw new MailProviderError('resend request failed', 'resend', false, { status: error.status })
        // Another try sends the same request, and it can not be sent.
        if (isOutboundFetchError(error) && error.code === 'invalid_request') throw new MailProviderError('resend request failed', 'resend', false)
        throw new MailProviderError('resend request unavailable', 'resend', true)
      }
      if (response.redirected || !response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new MailProviderError('resend request failed', 'resend', response.status === 429 || response.status >= 500, { status: response.status })
      }
      return acknowledgment(response, remainingMs(started, budgetMs))
    },
  }
}
