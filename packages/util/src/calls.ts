import type { Actor } from './actor.js'
import { isSameOrigin } from './csrf.js'
import { errorResponse } from './errors.js'
import { readBoundedText } from './outbound-fetch.js'

export interface CallOptions {
  /** The address of your site, such as `https://app.example.com`, or several. A change that comes from another website is refused. */
  origin: string | readonly string[]
  /**
   * Who is signed in, from your session and never from the request itself: `(answer) => auth.require(request, 'editor', answer)`. Null when
   * nobody is. What you set on `answer`, such as the cookie of a renewed session, reaches the browser.
   */
  actor(answer: Headers): Actor | null | Promise<Actor | null>
  /**
   * Who has this API key, for the programs of your customers: `(key) => keyActor(keys, key)` with `@openprim/auth`. Null when it does not work.
   *
   * A request with `Authorization: Bearer <key>` then belongs to the key alone. `actor` is not asked, so its cookies count for nothing, and it may
   * come from anywhere: take who it is from the actor that your call gets, and never from the cookies. Without `key`, and for every request
   * without that header, a change has to come from your own website. A program that forgot its key gets `KEY_MISSING`.
   */
  key?(key: string): Actor | null | Promise<Actor | null>
  /** What people read, by the code of the error. English unless you say otherwise. */
  texts?: Readonly<Record<string, string>>
  /** Gets what broke inside. `console.error` unless you say otherwise. */
  report?: (error: unknown) => void
}

/** One thing that the browser can ask for. Make it with `read`, `write`, `openRead` or `openWrite`. */
export interface Call {
  readonly method: 'GET' | 'POST'
  /** Also for people who are not signed in. */
  readonly open: boolean
  run(input: unknown, actor: Actor | null): unknown
}

const TEXTS = {
  INTERNAL: 'Something went wrong. Please try again.',
  INVALID_SESSION: 'Please sign in.',
  INVALID_KEY: 'This API key does not work.',
  KEY_MISSING: 'The API key is missing. Send it in the header Authorization: Bearer <key>.',
  PERMISSION_DENIED: 'You may not do this.',
  WRONG_ORIGIN: 'This has to be done on our own website.',
  METHOD_NOT_ALLOWED: 'This address does not do that.',
  NOT_OFFERED: 'This is not possible here.',
  INVALID_REQUEST: 'We could not read this. Please try again.',
  INVALID_INPUT: 'Please check what you entered.',
  TOO_BIG: 'This is too much at once.',
  RATE_LIMITED: 'That was too often. Please wait a few minutes.',
}

/** A browser sends at least one of them with nearly every request, and a program none. They only decide which refusal somebody reads. */
const FROM_A_BROWSER = ['cookie', 'origin', 'sec-fetch-site', 'referer']

/** An error that says itself what the visitor gets. */
export function refusal(code: string, status: number, field?: string): Error {
  return Object.assign(new Error(code), { publicError: { code, status } }, field === undefined ? {} : { field })
}

/** Gives back one value that came from the browser when it is of the right kind, and otherwise refuses it and says which one it was. */
export type Reads<T> = (value: unknown, field: string) => T
export type Shape = Readonly<Record<string, Reads<unknown>>>
export type InputOf<S extends Shape> = { [Name in keyof S]: ReturnType<S[Name]> }

const wrong = (field: string): never => { throw refusal('INVALID_INPUT', 422, field) }
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export const text: Reads<string> = (value, field) => typeof value === 'string' ? value : wrong(field)
/** JSON can say `1e999`, which is read as infinity. */
export const number: Reads<number> = (value, field) => typeof value === 'number' && Number.isFinite(value) ? value : wrong(field)
export const flag: Reads<boolean> = (value, field) => typeof value === 'boolean' ? value : wrong(field)
/** JSON has no dates, so they come as text. Years have four digits, as in the databases: one with five is a slip of the finger. */
export const date: Reads<Date> = (value, field) => {
  const at = typeof value === 'string' ? new Date(value) : new Date(Number.NaN)
  return Number.isNaN(at.getTime()) || !/^(?!0000)\d{4}-/.test(at.toISOString()) ? wrong(field) : at
}
/** Any object. Only for a function that checks what is in it. */
export const object: Reads<Record<string, unknown>> = (value, field) => isObject(value) ? value : wrong(field)
export const maybe = <T>(reads: Reads<T>): Reads<T | undefined> => (value, field) => value === undefined ? undefined : reads(value, field)
export const orNull = <T>(reads: Reads<T>): Reads<T | null> => (value, field) => value === null ? null : reads(value, field)
export const oneOf = <const T extends string>(...choices: readonly T[]): Reads<T> => (value, field) => choices.find((choice) => choice === value) ?? wrong(field)
export const listOf = <T>(reads: Reads<T>): Reads<T[]> => (value, field) => Array.isArray(value) ? value.map((each, index) => reads(each, `${field}.${index}`)) : wrong(field)
/** What is not named here is left out, and so is what the browser did not send. */
export const shape = <S extends Shape>(names: S): Reads<InputOf<S>> => (value, field) => {
  if (!isObject(value)) return wrong(field)
  const input: Record<string, unknown> = {}
  for (const [name, reads] of Object.entries(names)) {
    const read = reads(Object.hasOwn(value, name) ? value[name] : undefined, field ? `${field}.${name}` : name)
    if (read !== undefined) input[name] = read
  }
  return input as InputOf<S>
}

const signedIn = (method: Call['method']) => <S extends Shape>(input: S, run: (input: InputOf<S>, actor: Actor) => unknown): Call =>
  ({ method, open: false, run: (given, actor) => run(shape(input)(given, ''), actor!) })
const anybody = (method: Call['method']) => <S extends Shape>(input: S, run: (input: InputOf<S>, actor: Actor | null) => unknown): Call =>
  ({ method, open: true, run: (given, actor) => run(shape(input)(given, ''), actor) })
/** Something that changes nothing: `read({ id: text }, ({ id }, actor) => …)`. */
export const read = signedIn('GET')
/** Something that changes something, so that it has to come from your own site. */
export const write = signedIn('POST')
/** The same for people who are not signed in: the actor can be null. */
export const openRead = anybody('GET')
export const openWrite = anybody('POST')

const LOCAL = /^(?:localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/

function originsOf(given: string | readonly string[]): string[] {
  const origins = (typeof given === 'string' ? [given] : [...given]).map((each) => {
    const url = URL.canParse(each) ? new URL(each) : undefined
    if (url?.protocol === 'https:' || (url?.protocol === 'http:' && LOCAL.test(url.hostname))) return url.origin
    throw new TypeError('origin has to be the https address of your site, or http on localhost')
  })
  if (origins.length === 0) throw new TypeError('origin is missing')
  return origins
}

/** Text that a database can't keep: a zero, or half of a character. */
const BROKEN = /[\0\p{Surrogate}]/u

function parse(json: string): unknown {
  try {
    return JSON.parse(json, (key, value: unknown) => {
      if (BROKEN.test(key) || (typeof value === 'string' && BROKEN.test(value))) throw new TypeError('broken text')
      return value
    })
  } catch {
    throw refusal('INVALID_REQUEST', 400)
  }
}

async function readBody(request: Request, maxBytes: number): Promise<unknown> {
  let json: string
  try {
    json = await readBoundedText(new Response(request.body), { maxBytes })
  } catch (error) {
    throw (error as { code?: unknown } | null)?.code === 'too_large' ? refusal('TOO_BIG', 413) : refusal('INVALID_REQUEST', 400)
  }
  return parse(json)
}

/**
 * Several calls at one address: `GET ?call=menus&input={…}` for what only reads, and `POST ?call=createMenu` with the input as JSON for what
 * changes something. The answer is `{ [call]: result }`, by which `httpCalls` knows it. Errors have the shape of `errorResponse`.
 */
export async function handleCalls(
  request: Request, options: CallOptions, calls: Readonly<Record<string, Call>>, { maxBytes = 1024 * 1024 }: { maxBytes?: number } = {},
): Promise<Response> {
  const origins = originsOf(options.origin)
  const answer = new Headers({ 'cache-control': 'private, no-store' })
  try {
    const { method } = request, query = new URL(request.url).searchParams, name = query.get('call') ?? ''
    if (method !== 'GET' && method !== 'POST') {
      answer.set('allow', 'GET, POST')
      throw refusal('METHOD_NOT_ALLOWED', 405)
    }
    // A browser never adds a key by itself, as it does with cookies. Only this scheme: it does add `Basic`.
    const key = options.key && /^Bearer +(\S+)$/i.exec(request.headers.get('authorization')?.trim() ?? '')?.[1]
    const keyMissing = options.key && !key && FROM_A_BROWSER.every((header) => !request.headers.has(header))
    if (method === 'POST' && !key && !isSameOrigin(request.headers, origins)) throw keyMissing ? refusal('KEY_MISSING', 401) : refusal('WRONG_ORIGIN', 403)
    const call = Object.hasOwn(calls, name) ? calls[name] : undefined
    // A change never runs by GET, because another website can send one.
    if (call?.method !== method) throw refusal('NOT_OFFERED', 404)
    const actor = key ? await options.key!(key) : await options.actor(answer)
    if (key && !actor?.userId) throw refusal('INVALID_KEY', 401)
    if (!actor?.userId && !call.open) throw refusal(keyMissing ? 'KEY_MISSING' : 'INVALID_SESSION', 401)
    const input = method === 'GET' ? parse(query.get('input') ?? '{}') : await readBody(request, maxBytes)
    return Response.json({ [name]: await call.run(input, actor?.userId ? actor : null) ?? null }, { headers: answer })
  } catch (error) {
    return errorResponse(error, { ...TEXTS, ...options.texts }, { answer, report: options.report })
  }
}
