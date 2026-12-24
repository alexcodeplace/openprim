import { hmacSign, hmacVerify } from '@openprim/util/crypto'

/**
 * Server-issued, HMAC-signed render token. The timestamp is signed so a client cannot
 * forge `renderedAt` — `verifyRenderToken` recomputes the MAC over the EMBEDDED timestamp
 * before trusting it. Host emits at form-render, embeds as a hidden field.
 * Fail-closed: throws on an empty secret (delegated to `hmacSign`).
 */
export async function issueRenderToken(secret: string, now: number): Promise<string> {
  const t = String(now)
  const sig = await hmacSign(t, secret)
  return `${t}.${sig}`
}

/**
 * Constant-time verify of a render token. Recomputes the HMAC over the embedded timestamp
 * and compares (timing-safe) BEFORE reading the age — a forged/tampered token yields
 * `{ ok: false }` with NO `ageMs` leaked. Fail-closed on empty secret.
 */
export async function verifyRenderToken(
  secret: string,
  token: string,
  now: number,
): Promise<{ ok: boolean; ageMs?: number }> {
  const dot = token.indexOf('.')
  if (dot <= 0) return { ok: false }
  const t = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  const ok = await hmacVerify(t, secret, sig) // verify BEFORE trusting t
  if (!ok) return { ok: false }
  const issued = Number(t)
  if (!Number.isFinite(issued)) return { ok: false }
  return { ok: true, ageMs: now - issued }
}
