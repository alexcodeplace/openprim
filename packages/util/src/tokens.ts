/**
 * `@openprim/util/tokens` — random tokens. Store the `sha256` of one, never the token.
 */
import { sha256, timingSafeEqual, toBase64Url } from './crypto'

/** N cryptographically-random bytes (default 32), base64url-encoded (no padding). */
export function generateOpaqueToken(bytes = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}

/** Whether `hash` is the `sha256` of this token. Timing-safe — never `===`. */
export async function verifyToken(token: string, hash: string): Promise<boolean> {
  return timingSafeEqual(await sha256(token), hash)
}
