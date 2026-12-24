import { AsyncLocalStorage } from 'node:async_hooks'
import type { TextHost } from '../text.js'

/** A thread or an object asks from outside of any request. What the app does for a run belongs to the request that started it. */
export function inThisRequest(host: TextHost): TextHost {
  const inRequest = AsyncLocalStorage.snapshot()
  return { code: () => inRequest(host.code), call: (request) => inRequest(host.call, request) }
}
