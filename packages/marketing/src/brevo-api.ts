import { MarketingProviderError } from './index.js'

const BREVO_BASE = 'https://api.brevo.com/v3'

export type BrevoApiCreds = {
  apiKey: string
  fetch?: typeof fetch
}

type BrevoErrorBody = {
  message?: string
  code?: string
}

export async function brevoFetch(
  creds: BrevoApiCreds,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const fetchImpl = creds.fetch ?? fetch
  // A key that is missing, or that has a letter that no request can carry, stays wrong, so the error says not to try again. It doesn't repeat the key.
  try { if (!creds.apiKey.trim()) throw creds; new Headers({ key: creds.apiKey }) } catch { throw new MarketingProviderError('brevo invalid API key', 'brevo') }
  try {
    return await fetchImpl(`${BREVO_BASE}${path}`, {
      ...init,
      // Brevo answers itself. A redirect is an error, and the key goes nowhere else.
      redirect: 'manual',
      headers: {
        'api-key': creds.apiKey,
        accept: 'application/json',
        'content-type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })
  } catch (err) {
    throw new MarketingProviderError('brevo request failed', 'brevo', true, err)
  }
}

export async function parseBrevoError(response: Response): Promise<MarketingProviderError> {
  const body = (await response.json().catch(() => null)) as BrevoErrorBody | null
  const { status } = response
  return new MarketingProviderError(
    `brevo request failed (${status})`,
    'brevo',
    status === 429 || status >= 500,
    { ...body, status },
    // In seconds: https://developers.brevo.com/docs/limit-headers
    status === 429 ? Number(response.headers.get('x-sib-ratelimit-reset')) * 1000 || undefined : undefined,
  )
}

export function invalidAnswer(): MarketingProviderError {
  return new MarketingProviderError('brevo invalid response', 'brevo', true)
}

/** The longest that a request waits for its next try. When Brevo asks for more, the error says how long. */
const LONGEST_WAIT_MS = 60_000
const MOST_TRIES = 10

/** One request and its answer, or undefined when that is not JSON. After too many requests it waits as long as Brevo asks for. */
export async function askBrevo<T>(creds: BrevoApiCreds, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T | undefined> {
  for (let tries = 1; ; tries++) {
    const response = await brevoFetch(creds, path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    if (response.ok) return (await response.json().catch(() => undefined)) as T | undefined
    const error = await parseBrevoError(response)
    const wait = error.retryAfterMs ?? 1000
    if (response.status !== 429 || tries === MOST_TRIES || wait > LONGEST_WAIT_MS) throw error
    await new Promise<void>((resolve) => { setTimeout(resolve, wait) })
  }
}
