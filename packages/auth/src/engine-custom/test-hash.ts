import { toBase64 } from '@openprim/util/crypto'

/** What `hashPassword` of `@openprim/util` stored in earlier versions. For tests. */
export async function hashedEarlier(password: string, iterations = 100_000): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const hash = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-512' }, key, 512)
  return `pbkdf2sha512$${iterations}$${toBase64(salt)}$${toBase64(hash)}`
}
