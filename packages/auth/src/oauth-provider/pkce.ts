import { timingSafeEqual, toBase64Url } from '@openprim/util/crypto'

export async function deriveCodeChallengeS256(codeVerifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))
  return toBase64Url(digest)
}

export async function verifyCodeVerifierS256(
  codeVerifier: string,
  codeChallenge: string,
): Promise<boolean> {
  return timingSafeEqual(await deriveCodeChallengeS256(codeVerifier), codeChallenge)
}
