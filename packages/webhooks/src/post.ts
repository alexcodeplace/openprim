import { isOutboundFetchError, outboundFetch, remainingMs } from '@openprim/util/outbound-fetch'
import { isNotPublicError, publicUrl } from '@openprim/util/public-address'

/** How one try went. */
export interface DeliveryResult {
  /** The server answered with a 2xx status. */
  readonly ok: boolean
  /** Null when there was no answer. */
  readonly status: number | null
  /** The start of what the server said. Without a status it is `not-public`, `timeout` or `unreachable`. */
  readonly answer: string
}

export interface PostOptions {
  readonly fetch: typeof fetch
  /** For the request and its answer together. */
  readonly timeoutMs: number
}

const ANSWER_BYTES = 2048
const ANSWER_LENGTH = 500

/** Never throws and is never late: the status has arrived, and it alone decides. */
async function startOf(response: Response, timeoutMs: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<{ value: undefined }>((resolve) => { timer = setTimeout(() => { resolve({ value: undefined }) }, timeoutMs) })
  const decoder = new TextDecoder()
  let text = '', left = ANSWER_BYTES
  try {
    while (left > 0) {
      const { value } = await Promise.race([reader.read(), late])
      if (!value) break
      const part = value.subarray(0, left)
      left -= part.byteLength
      text += decoder.decode(part, { stream: true })
    }
  } catch {
    // The connection broke off. What came before is enough.
  } finally {
    clearTimeout(timer)
    void reader.cancel().catch(() => undefined)
  }
  return [...text.replace(/\p{Cc}+/gu, ' ').trim()].slice(0, ANSWER_LENGTH).join('')
}

/** Sends a body to an address on the public internet. A server that does not answer is a result, too. */
export async function post(address: string, headers: Record<string, string>, body: string, { fetch, timeoutMs }: PostOptions): Promise<DeliveryResult> {
  const nothing = (answer: 'not-public' | 'timeout' | 'unreachable'): DeliveryResult => ({ ok: false, status: null, answer })
  const url = publicUrl(address)
  if (!url) return nothing('not-public')
  const startedAt = Date.now()
  try {
    const response = await outboundFetch(url, { method: 'POST', headers, body }, { fetch, timeoutMs })
    return { ok: response.ok, status: response.status, answer: await startOf(response, remainingMs(startedAt, timeoutMs)) }
  } catch (error) {
    if (!isOutboundFetchError(error)) throw error
    if (error.code === 'redirect') return { ok: false, status: error.status || null, answer: '' }
    return nothing(isNotPublicError(error.cause) ? 'not-public' : error.code === 'deadline' ? 'timeout' : 'unreachable')
  }
}
