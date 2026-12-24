import { isSameOrigin } from '@openprim/util/csrf'
import { errorResponse } from '@openprim/util/errors'
import { readBoundedText } from '@openprim/util/outbound-fetch'
import { originsOf, type Auth } from './create-auth.js'
import { normalizeEmail } from './email-address.js'
import { RateLimitedError, WrongOriginError } from './errors.js'
import type { Principal, RateLimit, VisitorLimit } from './types.js'

type Emails = {
  /**
   * Somebody wants an account. Send a link to this address, and let them choose the password behind it: nobody knows yet whose address it is.
   * An address that has an account gets a link too, so that nobody has to be told about it here.
   */
  signUp?(email: string): Promise<void>
  /** Somebody forgot the password. Send a link if there is such a user, and do nothing if not. */
  requestPasswordReset?(email: string): Promise<void>
  /**
   * Gets the work of these two, because the answer does not wait for it: the time it takes would tell who has an account. On Workers,
   * `(work) => context.waitUntil(work)`. On a server of your own, `() => {}`. Errors go to `report`. What is not done when the server stops
   * is lost.
   */
  background(work: Promise<void>): void
  /** How many emails one address may get. */
  rateLimit: RateLimit
  /** How many emails one visitor may ask for, whatever the address: `limitVisitors(…)` from `@openprim/util/rate-limit`, with a number of its own. */
  visitorLimit: VisitorLimit
}
type NoEmails = { [Name in keyof Emails]?: undefined }

export type HandleAuthOptions = (Emails | NoEmails) & {
  /** From `createCustomAuth`, `createBetterAuth` or `createAuth`. */
  auth: Pick<Auth, 'signIn' | 'getSession' | 'signOut'>
  /** The address of your site, such as `https://app.example.com`, or several. A change that comes from another website is refused. */
  origin: string | readonly string[]
  /** Sets the password for the token of a link. False when the link was used before, is too old or never existed. */
  resetPassword?(token: string, password: string): Promise<boolean>
  /** For new passwords. 8 unless you say otherwise. */
  minPasswordLength?: number
  /** What the visitor reads, by the code of the error. English unless you say otherwise. */
  texts?: Readonly<Record<string, string>>
  /** Gets what broke inside. `console.error` unless you say otherwise. */
  report?: (error: unknown) => void
}

const TEXTS = {
  INTERNAL: 'Something went wrong. Please try again.',
  AUTH_SESSION_CHECK_FAILED: 'Something went wrong. Please try again in a moment.',
  INVALID_CREDENTIALS: 'The email or the password is wrong.',
  INVALID_SESSION: 'Please sign in.',
  RATE_LIMITED: 'That was too often. Please wait a few minutes.',
  WRONG_ORIGIN: 'This has to be done on our own website.',
  METHOD_NOT_ALLOWED: 'This address does not do that.',
  INVALID_REQUEST: 'We could not read this. Please try again.',
  INVALID_EMAIL: 'Please enter your email.',
  INVALID_PASSWORD: 'Please enter your password.',
  PASSWORD_TOO_LONG: 'Please choose a shorter password.',
  LINK_OVER: 'This link does not work any more. Please ask for a new one.',
  NOT_OFFERED: 'This is not possible here.',
}

/** An email and a password fit in well. */
const MAX_BODY_BYTES = 16 * 1024
const MAX_PASSWORD_LENGTH = 1024

function refused(code: string, status: number, field?: string): Error {
  return Object.assign(new Error(code), { publicError: { code, status } }, field === undefined ? {} : { field })
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = JSON.parse(await readBoundedText(new Response(request.body), { maxBytes: MAX_BODY_BYTES }))
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body as Record<string, unknown>
  } catch {
    // Too long, cut off or not JSON.
  }
  throw refused('INVALID_REQUEST', 400)
}

function emailOf({ email }: Record<string, unknown>): string {
  const address = typeof email === 'string' ? normalizeEmail(email) : null
  if (address === null) throw refused('INVALID_EMAIL', 422, 'email')
  return address
}

function textOf(value: unknown, code: string, field: string): string {
  if (typeof value !== 'string' || value === '') throw refused(code, 422, field)
  return value
}

/** Asks for the email and is done. Whether there is such a user, and what became of the email, stays inside. */
async function sendLater(request: Request, options: HandleAuthOptions, send: ((email: string) => Promise<void>) | undefined, email: string): Promise<void> {
  if (!send || !options.background) throw refused('NOT_OFFERED', 404)
  // The visitor first, so that somebody who tries many addresses does not use up the emails of their owners.
  await options.visitorLimit.check(request, 'auth:email')
  if (!(await options.rateLimit.limit({ key: `auth:email:${email}` })).success) throw new RateLimitedError()
  options.background(Promise.resolve().then(() => send(email)).catch(options.report ?? console.error))
}

async function answerTo(request: Request, options: HandleAuthOptions, origins: readonly string[], answer: Headers): Promise<Response> {
  const { auth } = options
  const answerWith = (user: Principal | null) => Response.json({ user }, { headers: answer })
  if (request.method === 'GET') return answerWith(await auth.getSession(request, answer))
  if (request.method !== 'POST' && request.method !== 'DELETE') {
    answer.set('allow', 'GET, POST, DELETE')
    throw refused('METHOD_NOT_ALLOWED', 405)
  }
  if (!isSameOrigin(request.headers, origins)) throw new WrongOriginError()
  if (request.method === 'DELETE') {
    await auth.signOut(request, answer)
    return new Response(null, { status: 204, headers: answer })
  }

  const body = await readBody(request)
  switch (body.action) {
    case 'sign-in': {
      // As it was typed: a wrong one gets the same answer as an unknown one.
      const email = textOf(body.email, 'INVALID_EMAIL', 'email')
      return answerWith(await auth.signIn(request, { email, password: textOf(body.password, 'INVALID_PASSWORD', 'password') }, answer))
    }
    case 'sign-up':
      await sendLater(request, options, options.signUp, emailOf(body))
      return new Response(null, { status: 202, headers: answer })
    case 'request-password-reset':
      await sendLater(request, options, options.requestPasswordReset, emailOf(body))
      return new Response(null, { status: 202, headers: answer })
    case 'reset-password': {
      if (!options.resetPassword) throw refused('NOT_OFFERED', 404)
      const password = textOf(body.password, 'INVALID_PASSWORD', 'password')
      // Before the link is used up, so that they can choose another one.
      if (password.length < (options.minPasswordLength ?? 8)) throw refused('PASSWORD_TOO_SHORT', 422, 'password')
      if (password.length > MAX_PASSWORD_LENGTH) throw refused('PASSWORD_TOO_LONG', 422, 'password')
      if (!(await options.resetPassword(textOf(body.token, 'LINK_OVER', 'token'), password))) throw refused('LINK_OVER', 400)
      return new Response(null, { status: 204, headers: answer })
    }
    default:
      throw refused('INVALID_REQUEST', 400)
  }
}

/**
 * The server side of signing in, at one address: `GET` for who is signed in, `POST` to sign in, `DELETE` to sign out, and `POST` for a new
 * account or a new password by email if you offer that. `httpAuth` of `@openprim/auth-react` speaks to it. No answer says who has an account.
 */
export async function handleAuth(request: Request, options: HandleAuthOptions): Promise<Response> {
  const origins = originsOf(options.origin)
  if ((options.signUp || options.requestPasswordReset) && (typeof options.background !== 'function'
    || typeof options.rateLimit?.limit !== 'function' || typeof options.visitorLimit?.check !== 'function')) {
    throw new TypeError('signUp and requestPasswordReset need background, rateLimit and visitorLimit')
  }
  const answer = new Headers({ 'cache-control': 'private, no-store' })
  try {
    return await answerTo(request, options, origins, answer)
  } catch (error) {
    const texts = { ...TEXTS, PASSWORD_TOO_SHORT: `Please choose a password with at least ${options.minPasswordLength ?? 8} characters.`, ...options.texts }
    return errorResponse(error, texts, { answer, report: options.report })
  }
}
