import type { ErrorAnswer } from '../errors.js'

/** What went wrong when the browser asked your server. `message` is for the person in front of it. */
export class HttpError extends Error {
  override readonly name = 'HttpError'
  constructor(
    message: string,
    /** From the server, such as `PERMISSION_DENIED`. `NO_ANSWER` without a connection, `NOT_OURS` when another page answered. */
    readonly code: string,
    /** Left out when no answer came. */
    readonly status?: number,
    /** The inputs that were wrong, each with a text of its own. */
    readonly fields: ErrorAnswer['error']['fields'] = [],
  ) {
    super(message)
  }
}

export function isHttpError(error: unknown): error is HttpError {
  return error instanceof Error && error.name === 'HttpError'
}

export interface HttpOptions {
  /** What people read when no answer came, for example without a connection. What the server refuses, it says in its own words. */
  noAnswer?: string
}

export interface AskOptions extends HttpOptions {
  /** The names whose values are dates. JSON has none, so they arrive as text. */
  dates?: readonly string[]
}

/** What `JSON.stringify` makes of a date. Other text with the same name stays text. */
const DATE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/
const notOurs = (status: number) => new HttpError(`The server gave an answer that we can not read (${status}).`, 'NOT_OURS', status)

/** Sends one request to your own server and reads its JSON. Everything that is not a success ends as an `HttpError`, also the errors of `errorResponse`. */
export async function askJson(
  url: string, init: RequestInit = {}, { noAnswer = 'There was no answer. Please check your connection and try again.', dates = [] }: AskOptions = {},
): Promise<{ status: number; answer: unknown }> {
  let response: Response, body: string
  try {
    response = await fetch(url, { credentials: 'same-origin', ...init })
    body = await response.text()
  } catch (error) {
    // You stopped it yourself.
    if (init.signal?.aborted) throw error
    throw new HttpError(noAnswer, 'NO_ANSWER')
  }
  const { ok, status } = response
  let answer: unknown
  try {
    answer = body === '' ? undefined : JSON.parse(body, (key, value: unknown) => typeof value === 'string' && dates.includes(key) && DATE.test(value) ? new Date(value) : value)
  } catch {
    throw notOurs(status)
  }
  if (ok) return { status, answer }
  const { code, message, fields } = ((answer as Partial<ErrorAnswer> | null | undefined)?.error ?? {}) as Partial<ErrorAnswer['error']>
  if (typeof code !== 'string' || typeof message !== 'string') throw notOurs(status)
  throw new HttpError(message, code, status, Array.isArray(fields) ? fields : [])
}

export interface HttpCalls {
  read<T>(call: string, input?: object): Promise<T>
  write<T>(call: string, input?: object): Promise<T>
}

/**
 * Asks `handleCalls` at this address. It takes only answers that come from there: a start page or a sign-in page that answers instead has not
 * done what you asked for.
 */
export function httpCalls(url: string, options: AskOptions = {}): HttpCalls {
  async function ask<T>(call: string, query: Record<string, string>, init?: RequestInit): Promise<T> {
    const { status, answer } = await askJson(`${url}${url.includes('?') ? '&' : '?'}${new URLSearchParams({ call, ...query })}`, init, options)
    if (typeof answer !== 'object' || answer === null || !Object.hasOwn(answer, call)) throw notOurs(status)
    return (answer as Record<string, T>)[call]!
  }
  return {
    read: (call, input = {}) => ask(call, { input: JSON.stringify(input) }),
    write: (call, input = {}) => ask(call, {}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }),
  }
}

export interface JsonRequest<T> {
  /** Goes into the address. What is `null` or `undefined` is left out, and a list is repeated. */
  query?: Readonly<Record<string, string | number | boolean | readonly (string | number)[] | null | undefined>>
  signal?: AbortSignal
  /** Checks or changes the answer. */
  parse?(answer: unknown): T
}

export interface HttpJson {
  get<T>(path: string, request?: JsonRequest<T>): Promise<T>
  post<T>(path: string, body?: unknown, request?: JsonRequest<T>): Promise<T>
  put<T>(path: string, body?: unknown, request?: JsonRequest<T>): Promise<T>
  patch<T>(path: string, body?: unknown, request?: JsonRequest<T>): Promise<T>
  delete<T>(path: string, body?: unknown, request?: JsonRequest<T>): Promise<T>
}

/** Asks your own routes: `const api = httpJson('/api')`, then `await api.put('/settings', { key, value })`. Errors are an `HttpError`. */
export function httpJson(base: string, options: AskOptions = {}): HttpJson {
  async function ask<T>(method: string, path: string, body: unknown, { query = {}, signal, parse }: JsonRequest<T> = {}): Promise<T> {
    const search = new URLSearchParams()
    for (const [name, value] of Object.entries(query)) {
      for (const each of Array.isArray(value) ? value : [value]) if (each !== undefined && each !== null) search.append(name, String(each))
    }
    const url = base.replace(/\/$/, '') + path
    // Not `size`, which Safari has only since version 17.
    const asked = search.toString()
    const { answer } = await askJson(asked ? `${url}${url.includes('?') ? '&' : '?'}${asked}` : url, {
      method,
      signal,
      // The browser says itself what a form with files is.
      ...(body instanceof FormData ? { body } : body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }, options)
    return parse ? parse(answer) : (answer as T)
  }
  return {
    get: (path, request) => ask('GET', path, undefined, request),
    post: (path, body, request) => ask('POST', path, body, request),
    put: (path, body, request) => ask('PUT', path, body, request),
    patch: (path, body, request) => ask('PATCH', path, body, request),
    delete: (path, body, request) => ask('DELETE', path, body, request),
  }
}
