import { isOutboundFetchError, outboundFetch, readBoundedText, remainingMs } from '@openprim/util/outbound-fetch'
import { MailProviderError, MailValidationError, validateMessage, type MailMessage } from './index.js'

/** For the request and the reading of its answer. */
const BUDGET_MS = 60_000
const MAX_RESPONSE_BYTES = 1024 * 1024

export type ProviderRequest = { method: 'POST' | 'DELETE'; headers: Record<string, string>; body?: unknown }

/**
 * One request to a provider's JSON API, and its answer, or undefined when that is not JSON. A redirect is refused, so the
 * key goes nowhere else. An error has the status and none of the provider's words, which can quote an address.
 */
export async function request(
  provider: string,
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
    if (isOutboundFetchError(error) && error.code === 'redirect') {
      throw new MailProviderError(`${provider} request failed`, provider, false, { status: error.status })
    }
    throw new MailProviderError(`${provider} request unavailable`, provider, true)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new MailProviderError(`${provider} request failed`, provider, response.status === 429 || response.status >= 500, { status: response.status })
  }
  try {
    return JSON.parse(await readBoundedText(response, { maxBytes: MAX_RESPONSE_BYTES, timeoutMs: remainingMs(started, BUDGET_MS) }))
  } catch {
    return undefined
  }
}

export function invalidResponse(provider: string): MailProviderError {
  return new MailProviderError(`${provider} invalid response`, provider, true)
}

export function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,255}$/.test(value)
}

export function checkApiKey(provider: string, apiKey: unknown): void {
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(apiKey)) throw new MailValidationError(`invalid ${provider} apiKey`, 'apiKey')
}

/** What createMail checks, plus a recipient, and with only the field in the error. A file that nothing would send is refused too. */
export function checkMessage(msg: MailMessage, canAttach: boolean): void {
  const refuse = (field: string) => new MailValidationError(`invalid ${field}`, field)
  if (!msg || typeof msg !== 'object') throw refuse('message')
  try {
    validateMessage(msg)
  } catch (error) {
    throw refuse((error instanceof MailValidationError && error.field) || 'message')
  }
  if (!msg.to?.length) throw refuse('to')
  if (!canAttach && (msg as { attachments?: unknown[] }).attachments?.length) {
    throw new MailValidationError('no attachments can go with this email', 'attachments')
  }
}
