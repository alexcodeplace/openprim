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

/** Structural guard: true for an OutboundFetchError from any copy of this module (a bundled copy has its own class). */
export function isOutboundFetchError(value: unknown): value is OutboundFetchError {
  const { name, code } = (value ?? {}) as { name?: unknown; code?: unknown }
  return name === 'OutboundFetchError' && typeof code === 'string' && Object.hasOwn(MESSAGES, code)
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
 * Does `work` until it ends, `timeoutMs` is over (rounded up to a whole millisecond, else a RangeError) or a signal aborts,
 * whichever is first. `interrupt` rejects at the last two, right before `stop` ends what still runs, so work that races it
 * never waits for a source that ignores being stopped. Every failure comes out as an OutboundFetchError, and an abort is always
 * `canceled`, whatever error it caused. `otherwise` gives the code of an error that says nothing itself.
 */
async function inTime<T>(
  timeoutMs: number | undefined,
  signals: readonly (AbortSignal | null | undefined)[],
  stop: (error: OutboundFetchError) => void,
  work: (interrupt: Promise<never>) => Promise<T>,
  otherwise: (error: unknown) => OutboundFetchErrorCode,
): Promise<T> {
  const ms = timeoutMs === undefined ? 1 : Math.ceil(timeoutMs)
  if (!(ms > 0 && ms <= OUTBOUND_MAX_TIMEOUT_MS)) throw new RangeError('timeoutMs must be above 0 and at most ' + OUTBOUND_MAX_TIMEOUT_MS)
  let timer: ReturnType<typeof setTimeout> | undefined
  let interrupted: OutboundFetchError | undefined
  let end!: (code: OutboundFetchErrorCode) => void
  const interrupt = new Promise<never>((_, reject) => {
    end = (code) => { reject(interrupted ??= new OutboundFetchError(code)); stop(interrupted) }
  })
  interrupt.catch(() => undefined)
  const onAbort = () => end('canceled')
  try {
    if (timeoutMs !== undefined) timer = setTimeout(() => end('deadline'), ms)
    for (const signal of signals) {
      signal?.addEventListener('abort', onAbort)
      if (signal?.aborted) onAbort()
    }
    if (interrupted) throw interrupted
    return await work(interrupt)
  } catch (error) {
    // An abort can also end the work itself, and then the error of the work arrives first.
    const code = interrupted?.code ??
      (signals.some((signal) => signal?.aborted) ? 'canceled' : isOutboundFetchError(error) ? error.code : otherwise(error))
    if (isOutboundFetchError(error) && error.code === code) throw error
    throw new OutboundFetchError(code, code === 'invalid_request' ? {} : { cause: error })
  } finally {
    clearTimeout(timer)
    for (const signal of signals) signal?.removeEventListener('abort', onAbort)
  }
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
  const caller = options.signal ?? undefined
  // The request's deadline has a signal of its own, used only until the response arrives, so it never aborts the body afterwards.
  const deadline = options.timeoutMs === undefined ? undefined : new AbortController()
  const signal = caller && deadline ? AbortSignal.any([caller, deadline.signal]) : (caller ?? deadline?.signal)
  const response = await inTime(options.timeoutMs, [caller], (error) => deadline?.abort(error), (interrupt) => {
    const sent = new Promise<Response>((resolve) => { resolve(transport(input, { ...init, redirect: 'manual', signal })) })
    // A transport that ignores its signal can still hand over a response later. Nobody reads that one.
    interrupt.catch(() => sent.then(cancelBody)).catch(() => undefined)
    return Promise.race([sent, interrupt])
  }, () => {
    // The runtime refuses an address or a header here as it does in fetch. The body of a given Request may be used up by now.
    // The URL is parsed by itself, so that the answer does not depend on whether this runtime's Request looks at it.
    try { new Request(new URL((input as Request).url ?? input), { headers: init.headers }) } catch { return 'invalid_request' }
    return 'network'
  })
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
  const length = response.headers.get('content-length')
  if (length !== null && /^\d+$/.test(length) && Number(length) > maxBytes) {
    cancelBody(response)
    throw new OutboundFetchError('too_large')
  }
  if (response.body === null) return new Uint8Array(0)
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    await inTime(options.timeoutMs, [options.signal, callers.get(response)], cancel, async (interrupt) => {
      while (true) {
        // The interrupt is first in the race, because a cancelled body also reads as one that is done.
        const { done, value } = await Promise.race([interrupt, reader.read()])
        if (done) return
        size += value.byteLength
        if (size > maxBytes) {
          cancel()
          throw new OutboundFetchError('too_large')
        }
        chunks.push(value)
      }
      // An abort by a signal that is not known here shows by the name of its error.
    }, (error) => ((error as { name?: unknown } | null | undefined)?.name === 'AbortError' ? 'canceled' : 'network'))
  } finally {
    // A read can still be pending after an interrupt: releasing may throw where the runtime predates releasing with a pending read.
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
  catch { throw new OutboundFetchError('invalid_text') }
}
