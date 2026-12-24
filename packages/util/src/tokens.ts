/**
 * `@openprim/util/tokens` — opaque CSPRNG tokens (store the hash, never the token).
 */
import { sha256, timingSafeEqual, toBase64Url } from './crypto'

/** N cryptographically-random bytes (default 32), base64url-encoded (no padding). */
export function generateOpaqueToken(bytes = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}

/** SHA-256 hex digest of `token` — the value stored in the DB. */
export async function hashToken(token: string): Promise<string> {
  return sha256(token)
}

/** True when `token` hashes to `hash`. Timing-safe — never `===`. */
export async function verifyToken(token: string, hash: string): Promise<boolean> {
  const computed = await hashToken(token)
  return timingSafeEqual(computed, hash)
}
