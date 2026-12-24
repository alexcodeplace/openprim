import { isRedirectResponse } from '@openprim/util/outbound-fetch'
import { AIError, FatalError, TransientError } from './index.js'

/** Sends one request and reads its answer as text. A connection that fails is a failure of the provider, so that the next one can be asked. */
export async function readAnswer(provider: string, fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<{ response: Response; text: string }> {
  try {
    const response = await fetchImpl(url, { ...init, redirect: 'manual' })
    // Followed, it would take the key and the messages to another address.
    if (isRedirectResponse(response)) {
      void response.body?.cancel().catch(() => undefined)
      throw new FatalError(`${provider} answered with a redirect, and it is not followed. Is the baseUrl the final address?`, provider, undefined, { reason: 'unknown' })
    }
    return { response, text: await response.text() }
  } catch (error) {
    // The app ended the request itself, or its `fetch` says already what went wrong.
    if (error instanceof AIError || (error as { name?: unknown } | null)?.name === 'AbortError') throw error
    // An address or a key that can't be sent. The runtime quotes it in its error, so that one is left out.
    try { new Request(url, { headers: init.headers }) } catch { throw new FatalError(`The request to ${provider} is invalid`, provider, undefined, { reason: 'bad_request' }) }
    throw new TransientError(`${provider} can't be reached`, provider, error, { reason: 'network' })
  }
}
