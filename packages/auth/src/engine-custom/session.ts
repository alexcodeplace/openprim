/**
 * Raw Web-Crypto HS256 session tokens.
 * Recomputes HMAC over received `header.payload`; never trusts header `alg`.
 */
import { fromBase64, toBase64Url } from '@openprim/util/crypto'

const ALG = { name: 'HMAC', hash: 'SHA-256' } as const
const SKEW_SECS = 30
/** How long an access token works without asking for a new one. */
export const ACCESS_TOKEN_TTL_SECS = 15 * 60

const enc = new TextEncoder()

const _hmacKeyCache = new Map<string, CryptoKey>()

export type AccessClaims = {
  sub: string
  sid: string
  sv: number
  iat: number
  exp: number
  /** Which renewal this token belongs to. Missing on the first one of a session, and on one for a request beside a renewal. */
  jti?: string
}

const jsonToBase64Url = (value: unknown): string => toBase64Url(enc.encode(JSON.stringify(value)))

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const cached = _hmacKeyCache.get(secret)
  if (cached) return cached
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), ALG, false, [
    'sign',
    'verify',
  ])
  _hmacKeyCache.set(secret, key)
  return key
}

const HEADER_B64 = jsonToBase64Url({ alg: 'HS256', typ: 'JWT' })

export async function signSession(
  claims: Omit<AccessClaims, 'iat' | 'exp'>,
  secret: string,
  ttlSec = ACCESS_TOKEN_TTL_SECS,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const payload: AccessClaims = { ...claims, iat: now, exp: now + ttlSec }
  const headerPayload = `${HEADER_B64}.${jsonToBase64Url(payload)}`
  const key = await importHmacKey(secret)
  const sig = await crypto.subtle.sign(ALG, key, enc.encode(headerPayload))
  return `${headerPayload}.${toBase64Url(sig)}`
}

/**
 * Who a session token was made for, or null when it is not genuine or too old. It never throws. With several secrets, one of them has to
 * fit. `expired` takes a genuine token whose time is over, too: enough to end its session, and for nothing else.
 */
export async function verifySession(
  jwt: string,
  secrets: string | string[],
  opts?: { minSessionVersion?: number; expired?: boolean },
): Promise<AccessClaims | null> {
  try {
    const parts = jwt.split('.')
    if (parts.length !== 3) return null

    const [headerB64, payloadB64, sigB64] = parts as [string, string, string]
    const sigBytes = fromBase64(sigB64)
    const headerPayload = enc.encode(`${headerB64}.${payloadB64}`)

    const secretList = Array.isArray(secrets) ? secrets : [secrets]
    let verified = false
    for (const secret of secretList) {
      const key = await importHmacKey(secret)
      const ok = await crypto.subtle.verify(
        ALG,
        key,
        sigBytes.buffer as ArrayBuffer,
        headerPayload,
      )
      if (ok) {
        verified = true
        break
      }
    }
    if (!verified) return null

    const raw = JSON.parse(new TextDecoder().decode(fromBase64(payloadB64))) as Record<
      string,
      unknown
    >
    const now = Math.floor(Date.now() / 1000)

    if (typeof raw.exp !== 'number' || (!opts?.expired && now > raw.exp + SKEW_SECS)) return null
    if (typeof raw.iat !== 'number' || raw.iat > now + SKEW_SECS) return null
    if (typeof raw.sub !== 'string' || typeof raw.sid !== 'string' || typeof raw.sv !== 'number') {
      return null
    }

    if (opts?.minSessionVersion !== undefined && raw.sv < opts.minSessionVersion) {
      return null
    }

    return {
      sub: raw.sub,
      sid: raw.sid,
      sv: raw.sv,
      iat: raw.iat,
      exp: raw.exp,
      ...(typeof raw.jti === 'string' && raw.jti ? { jti: raw.jti } : {}),
    }
  } catch {
    return null
  }
}
