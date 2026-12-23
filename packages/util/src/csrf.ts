/**
 * `@openprim/util/csrf` — CSRF defense primitives (pure, zero-dep).
 *
 * For state-changing requests with a cookie session:
 *   - a token that belongs to one session (issueSessionCsrfToken, verifySessionCsrfToken), enough by itself
 *   - an Origin / Sec-Fetch-Site same-origin check (isSameOrigin)
 *   - a double-submit token for a form without a session (issueCsrfToken, verifyDoubleSubmit), always with isSameOrigin
 *
 * Bearer-token requests carry no ambient cookie credential → CSRF is N/A for them; the host
 * SHOULD exempt token-authenticated requests BEFORE calling these guards.
 *
 * Predicates return `boolean` (util convention); fail-closed — any uncertainty yields `false`.
 * The host responds 403 on `false`.
 */
import { generateOpaqueToken } from './tokens'
import { hmacSign, hmacVerify, timingSafeEqual } from './crypto'

/** The random part as `issueSessionCsrfToken` makes it. It has no colon, so it can not reach into the session ID after it. */
const RANDOM_PART = /^[\w-]{43}$/
const sessionMessage = (random: string, sessionId: string) => `@openprim/util/csrf:${random}:${sessionId}`

/**
 * A token that works for this session only. Give it to your pages in a cookie, a meta tag or a response, and let them send it
 * back in a header or a field. `secret` stays on the server.
 */
export async function issueSessionCsrfToken(sessionId: string, secret: string): Promise<string> {
  if (!sessionId) throw new TypeError('sessionId must not be empty')
  const random = generateOpaqueToken(32)
  return `${random}.${await hmacSign(sessionMessage(random, sessionId), secret)}`
}

/** Whether `issueSessionCsrfToken` made this token for this session. Await it: a promise is always true. */
export async function verifySessionCsrfToken(
  submittedToken: string | null | undefined,
  sessionId: string | null | undefined,
  secret: string,
): Promise<boolean> {
  const [random, signature, ...rest] = submittedToken?.split('.') ?? []
  if (!random || !RANDOM_PART.test(random) || !signature || rest.length > 0 || !sessionId) return false
  return hmacVerify(sessionMessage(random, sessionId), secret, signature)
}

/** Issue an opaque CSRF token for the double-submit pattern (32 random bytes, base64url). */
export function issueCsrfToken(): string {
  return generateOpaqueToken(32)
}

/**
 * Double-submit verify: the token stored in a cookie vs the token echoed back in a request
 * header/body field. It says only that the two are equal, not who chose them, and another subdomain can set a cookie for
 * your domain. So check `isSameOrigin` as well, and start the name of the cookie with `__Host-`. With a session, use
 * `verifySessionCsrfToken` instead. Constant-time compare (timingSafeEqual). Fail-closed: either side
 * null/undefined/empty → `false` (before the compare — a present-vs-absent check is not a
 * secret-timing leak). Equal-length, equal-value → `true`.
 */
export function verifyDoubleSubmit(
  cookieToken: string | null | undefined,
  submittedToken: string | null | undefined,
): boolean {
  if (!cookieToken || !submittedToken) return false
  return timingSafeEqual(cookieToken, submittedToken)
}

/**
 * Origin-based CSRF defense for state-changing requests. Returns `true` IFF same-origin:
 *   - `Origin` header present → must be ∈ `allowedOrigins` (exact string match)
 *   - `Origin` absent         → `Sec-Fetch-Site` ∈ {'same-origin','none'}
 *   - neither present         → `false` (fail-closed)
 *
 * Bearer-token requests have no ambient cookie credential — CSRF is N/A; the host SHOULD exempt
 * them before calling this.
 */
export function isSameOrigin(headers: HeadersInit, allowedOrigins: readonly string[]): boolean {
  const h = headers instanceof Headers ? headers : new Headers(headers)
  const origin = h.get('origin')
  if (origin !== null) {
    return allowedOrigins.includes(origin)
  }
  const site = h.get('sec-fetch-site')
  return site === 'same-origin' || site === 'none'
}
