import { isOutboundFetchError, outboundFetch, readBoundedText, remainingMs } from '@openprim/util/outbound-fetch'
import { MailProviderError, MailValidationError, validateMessage, type MailMessage } from './index.js'
import { waitMs } from './wait.js'

/** For the request and the reading of its answer. */
const BUDGET_MS = 60_000
const MAX_RESPONSE_BYTES = 1024 * 1024
/** Where each provider says how long to wait. */
const WAIT = { resend: 'retry-after', brevo: 'x-sib-ratelimit-reset', sendgrid: 'x-ratelimit-reset' }

export type ProviderRequest = { method: 'POST' | 'DELETE'; headers: Record<string, string>; body?: unknown }

/**
 * One request to a provider's JSON API, and its answer, or undefined when that is not JSON. A redirect is refused, so the
 * key goes nowhere else. The provider's own words can quote an address, so they are in the cause of an error and not in its message.
 */
export async function request(
  provider: keyof typeof WAIT,
  url: string,
  { method, headers, body }: ProviderRequest,
  fetchImpl: typeof fetch | undefined,
): Promise<unknown> {
  const started = Date.now()
  let response: Response
  try {
    response = await outboundFetch(url, {
      method,
      credentials: 'omit',
      cache: 'no-store',
      headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, { fetch: fetchImpl, timeoutMs: BUDGET_MS })
  } catch (error) {
    // Neither a redirect nor a request that can not be sent ends differently the next time.
    if (isOutboundFetchError(error) && !error.retryable) {
      throw new MailProviderError(`${provider} request failed`, provider, false, { status: error.status })
    }
    throw new MailProviderError(`${provider} request unavailable`, provider, true, error)
  }
  let answer: unknown
  try {
    answer = JSON.parse(await readBoundedText(response, { maxBytes: MAX_RESPONSE_BYTES, timeoutMs: remainingMs(started, BUDGET_MS) }))
  } catch {
    // Not JSON. After a refusal the status says enough, and after a success the caller decides.
  }
  const { ok, status } = response
  if (!ok) {
    throw new MailProviderError(`${provider} request failed (${status})`, provider, status === 429 || status >= 500, { ...(answer as object | undefined), status }, status, waitMs(response, WAIT[provider]))
  }
  return answer
}

export function invalidResponse(provider: string, retryable = true): MailProviderError {
  return new MailProviderError(`${provider} invalid response`, provider, retryable)
}

export function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,255}$/.test(value)
}

export function checkApiKey(provider: string, apiKey: unknown): void {
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(apiKey)) throw new MailValidationError(`invalid ${provider} apiKey`, 'apiKey')
}

/** What createMail checks, plus a recipient. */
export function checkMessage(msg: MailMessage): void {
  try {
    validateMessage(msg)
  } catch (error) {
    throw error instanceof MailValidationError ? error : new MailValidationError('invalid message', 'message')
  }
  if (!msg.to?.length) throw new MailValidationError('to is required', 'to')
}
