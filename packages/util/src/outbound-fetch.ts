/**
 * Outbound HTTP for server code that runs on Cloudflare Workers (workerd) and on Node: one request, no redirect followed, an
 * optional deadline, and bounded body readers.
 *
 * Workers' fetch accepts only `redirect: 'follow'` or `'manual'`; `'error'` throws a TypeError before any request is sent.
 * So every request goes out with `redirect: 'manual'` and a redirect answer (any 3xx status, or an opaque redirect where the
 * runtime gives one) becomes `OutboundFetchError('redirect')` after its body is cancelled. Nothing follows the Location, so
 * the request's credentials (API keys, bearer tokens) never reach a redirect target.
 */

/**
 * Why there is no usable answer: a redirect, the network, the deadline, the caller, a body over the cap, a body that is no
 * UTF-8 text, or a request that can not be sent at all because of its address or a header.
 */
export type OutboundFetchErrorCode = 'redirect' | 'network' | 'deadline' | 'canceled' | 'too_large' | 'invalid_text' | 'invalid_request'

/** The default cap of a bounded body read: 16 MiB. */
export const OUTBOUND_MAX_BYTES = 16 * 1024 * 1024

/**
 * A typed outbound failure. Its message is fixed per code and never carries the URL, headers, body or the cause's text.
 * `retryable` is true for network failures and the deadline, and false for the others.
 * `status` is the redirect answer's status (0 for an opaque redirect); `cause` is the transport's own error, when there was one.
 * `invalid_request` never has a cause, because the runtime's error quotes the address or the header, and so a key in them.
 */
export class OutboundFetchError extends Error {
  override readonly name = 'OutboundFetchError'
  readonly code: OutboundFetchErrorCode
  readonly retryable: boolean
  readonly status: number | undefined
  constructor(code: OutboundFetchErrorCode, options: { status?: number; cause?: unknown } = {}) {
    // The transport's own error stays reachable as the (non-enumerable) cause, for callers that keep their old rethrow.
    super(MESSAGES[code], options.cause === undefined ? undefined : { cause: options.cause })
    this.code = code
    this.retryable = code === 'network' || code === 'deadline'
    this.status = options.status
  }
}

const MESSAGES: Readonly<Record<OutboundFetchErrorCode, string>> = {
  redirect: 'outbound request was redirected',
  network: 'outbound request failed',
  deadline: 'outbound request deadline exceeded',
  canceled: 'outbound request canceled',
  too_large: 'outbound response exceeds its size limit',
  invalid_text: 'outbound response is not UTF-8 text',
  invalid_request: 'outbound request is invalid',
}

const CODES = new Set<unknown>(Object.keys(MESSAGES))

/** Structural guard: true for an OutboundFetchError from any copy of this module (a bundled copy has its own class). */
export function isOutboundFetchError(value: unknown): value is OutboundFetchError {
  return value instanceof OutboundFetchError || (typeof value === 'object' && value !== null &&
    (value as { name?: unknown }).name === 'OutboundFetchError' && CODES.has((value as { code?: unknown }).code))
}

/** The caller's signal of each response, which a read of its body follows too. */
const callers = /* @__PURE__ */ new WeakMap<Response, AbortSignal>()

/** A request's init without the two fields this module owns. */
export type OutboundRequestInit = Omit<RequestInit, 'redirect' | 'signal'>

export interface OutboundFetchOptions {
  /** The transport; `globalThis.fetch` (read at call time) when omitted. */
  fetch?: typeof fetch
  /** The caller's cancellation; it also cancels a body still being read. */
  signal?: AbortSignal | null
  /**
   * A deadline for the request, in milliseconds (any positive finite number, rounded up to a whole millisecond, at most
   * OUTBOUND_MAX_TIMEOUT_MS). It ends when the response arrives: it never cuts off a body being read. It holds even against a
   * transport that ignores its signal. Bound the body read with readBoundedBytes' own `timeoutMs`
   * (remainingMs gives what is left of a budget).
   */
  timeoutMs?: number
}

/**
 * The longest deadline: 2^31 - 1 ms (about 24.8 days), the largest delay a timer keeps. Node clamps a longer setTimeout delay
 * to 1 ms, so a longer `timeoutMs` would fire at once; it is refused instead (RangeError, before anything is sent or read).
 */
export const OUTBOUND_MAX_TIMEOUT_MS = 2_147_483_647

/**
 * A positive finite number of milliseconds, rounded up to a whole millisecond, at most OUTBOUND_MAX_TIMEOUT_MS after rounding;
 * anything else is a RangeError.
 */
function wholeMs(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new RangeError(name + ' must be a positive finite number')
  const ms = Math.ceil(value)
  if (ms > OUTBOUND_MAX_TIMEOUT_MS) throw new RangeError(name + ' must be at most ' + OUTBOUND_MAX_TIMEOUT_MS + ' ms')
  return ms
}

/**
 * What is left of a budget of `budgetMs` started at `startedAt` (Date.now()), at least 1 ms, so a call site can give the body
 * read the remainder of the request's budget.
 */
export function remainingMs(startedAt: number, budgetMs: number, now: number = Date.now()): number {
  return Math.min(OUTBOUND_MAX_TIMEOUT_MS, Math.max(1, Math.ceil(budgetMs - (now - startedAt))))
}

/** True when a response is a redirect answer: an opaque redirect, or any 3xx status. */
export function isRedirectResponse(response: Response): boolean {
  return response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)
}

function cancelBody(response: Response): void {
  // Best-effort: the typed failure is what the caller acts on.
  void response.body?.cancel().catch(() => undefined)
}

/**
 * Sends one request with `redirect: 'manual'`; resolves the response when it is not a redirect (any other status, the
 * caller judges it). Rejects with OutboundFetchError: `redirect` for a 3xx or opaque redirect (body cancelled, Location not
 * followed), `deadline` when `timeoutMs` passed, `canceled` when the caller's signal aborted, `invalid_request` when the
 * address or a header can not be sent, `network` for any other transport failure. The init's own `redirect` and `signal` are never used.
 */
export async function outboundFetch(input: string | URL | Request, init: OutboundRequestInit = {}, options: OutboundFetchOptions = {}): Promise<Response> {
  const transport = options.fetch ?? globalThis.fetch
  if (typeof transport !== 'function') throw new OutboundFetchError('network')
  const timeoutMs = options.timeoutMs === undefined ? undefined : wholeMs(options.timeoutMs, 'timeoutMs')
  const caller = options.signal ?? undefined
  if (caller?.aborted) throw new OutboundFetchError('canceled')
  // The request's deadline is a timer of its own, cleared when the response arrives, so it never aborts the body afterwards.
  const deadline = timeoutMs === undefined ? undefined : new AbortController()
  const signal = caller && deadline ? AbortSignal.any([caller, deadline.signal]) : (caller ?? deadline?.signal)
  const { redirect: _redirect, signal: _signal, ...rest } = init as RequestInit
  // The call races the deadline and the caller's cancellation, so a transport that ignores its signal still ends here at the
  // deadline (or the abort) with the typed error; a response it hands over later has its body cancelled.
  let timer: ReturnType<typeof setTimeout> | undefined
  let interrupted: OutboundFetchError | undefined
  let stop: ((error: OutboundFetchError) => void) | undefined
  const interrupt = new Promise<never>((_, reject) => { stop = (error) => { interrupted ??= error; reject(interrupted) } })
  interrupt.catch(() => undefined)
  const onAbort = () => stop!(new OutboundFetchError('canceled'))
  caller?.addEventListener('abort', onAbort, { once: true })
  let response: Response
  try {
    if (deadline) timer = setTimeout(() => { const error = new OutboundFetchError('deadline'); deadline.abort(error); stop!(error) }, timeoutMs)
    let sent: Promise<Response>
    try { sent = Promise.resolve(transport(input, { ...rest, redirect: 'manual', ...(signal ? { signal } : {}) })) }
    catch (error) { sent = Promise.reject(error) }
    sent.then(late => { if (interrupted !== undefined) cancelBody(late) }, () => undefined)
    response = await Promise.race([sent, interrupt])
  } catch (error) {
    if (interrupted !== undefined) throw new OutboundFetchError(interrupted.code, error === interrupted ? {} : { cause: error })
    if (isOutboundFetchError(error)) throw error
    if (caller?.aborted) throw new OutboundFetchError('canceled', { cause: error })
    if (deadline?.signal.aborted) throw new OutboundFetchError('deadline', { cause: error })
    // The runtime refuses an address or a header here as it does in fetch. The body of a given Request may be used up by now.
    // The URL is parsed by itself, so that the answer does not depend on whether this runtime's Request looks at it.
    try { new Request(new URL((input as Request).url ?? input), { headers: rest.headers }) } catch { throw new OutboundFetchError('invalid_request') }
    throw new OutboundFetchError('network', { cause: error })
  } finally {
    clearTimeout(timer)
    caller?.removeEventListener('abort', onAbort)
  }
  if (isRedirectResponse(response)) {
    cancelBody(response)
    throw new OutboundFetchError('redirect', { status: response.status })
  }
  if (caller) callers.set(response, caller)
  return response
}

export interface BoundedReadOptions {
  /** The most bytes read; OUTBOUND_MAX_BYTES (16 MiB) when omitted. */
  maxBytes?: number
  /**
   * Cancels the read: the body is cancelled and the read rejects with OutboundFetchError('canceled'). The signal that
   * outboundFetch got for this response does the same, so it need not be given again.
   */
  signal?: AbortSignal | null
  /**
   * A deadline for the whole read, in milliseconds (any positive finite number, rounded up): past it the body is cancelled and
   * the read rejects with OutboundFetchError('deadline'). A call site passes what is left of its budget (remainingMs).
   */
  timeoutMs?: number
}

/**
 * Reads a whole body up to `maxBytes`, within `timeoutMs` when given. A declared Content-Length over the cap, or more bytes
 * streamed than the cap, cancels the body and rejects with OutboundFetchError('too_large'); the deadline cancels it and
 * rejects with 'deadline'; a connection that breaks off is 'network', with the stream's own error as the cause; a missing body
 * reads as zero bytes.
 */
export async function readBoundedBytes(response: Response, options: BoundedReadOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  const maxBytes = options.maxBytes ?? OUTBOUND_MAX_BYTES
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('maxBytes must be a non-negative integer')
  const signals = [options.signal, callers.get(response)].filter((signal) => signal != null)
  const aborted = () => signals.some((signal) => signal.aborted)
  const length = response.headers.get('content-length')
  if (length !== null && /^\d+$/.test(length) && Number(length) > maxBytes) {
    cancelBody(response)
    throw new OutboundFetchError('too_large')
  }
  const timeoutMs = options.timeoutMs === undefined ? undefined : wholeMs(options.timeoutMs, 'timeoutMs')
  if (response.body === null) return new Uint8Array(0)
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  let expired = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  // A source that ignores cancel never settles its pending read: racing the deadline and the caller's abort ends the wait.
  const deadline = new Promise<never>((_, reject) => {
    if (timeoutMs !== undefined) timer = setTimeout(() => { expired = true; cancel(); reject(new OutboundFetchError('deadline')) }, timeoutMs)
    onAbort = () => { cancel(); reject(new OutboundFetchError('canceled')) }
    for (const signal of signals) signal.addEventListener('abort', onAbort, { once: true })
  })
  deadline.catch(() => undefined)
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    if (aborted()) { cancel(); throw new OutboundFetchError('canceled') }
    while (true) {
      const { done, value } = await Promise.race([reader.read(), deadline])
      if (expired) throw new OutboundFetchError('deadline')
      if (aborted()) { cancel(); throw new OutboundFetchError('canceled') }
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        cancel()
        throw new OutboundFetchError('too_large')
      }
      chunks.push(value)
    }
  } catch (error) {
    if (isOutboundFetchError(error)) throw error
    // An abort can also end the response itself, and then the stream's own error arrives first. A signal that is not known here
    // shows by the name of that error.
    const canceled = aborted() || (error as { name?: unknown } | null | undefined)?.name === 'AbortError'
    throw new OutboundFetchError(canceled ? 'canceled' : 'network', { cause: error })
  } finally {
    clearTimeout(timer)
    for (const signal of signals) signal.removeEventListener('abort', onAbort!)
    // A read left pending by the deadline race: releasing may throw where the runtime predates releasing with a pending read.
    try { reader.releaseLock() } catch { /* the stream is cancelled; the lock goes with it */ }
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** Reads a whole body as strict UTF-8 text up to `maxBytes` (readBoundedBytes); anything else is OutboundFetchError('invalid_text'). */
export async function readBoundedText(response: Response, options: BoundedReadOptions = {}): Promise<string> {
  const bytes = await readBoundedBytes(response, options)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch (error) { throw new OutboundFetchError('invalid_text', { cause: error }) }
}
