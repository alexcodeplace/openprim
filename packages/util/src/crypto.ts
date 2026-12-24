/**
 * `@openprim/util/crypto` — bytes as text, SHA-256, HMAC, secrets for your database, and a comparison in constant time.
 *
 * `timingSafeEqual` is safe only for equal-expected-length comparands (hashes, tokens).
 * The length guard returns early — do not use for variable-length secrets.
 */

/**
 * Portable constant-time string comparison (NOT `crypto.subtle.timingSafeEqual` — CF-only).
 * Safe only when `a` and `b` are expected to be the same length (e.g. hex hashes).
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder()
  const bufA = encoder.encode(a)
  const bufB = encoder.encode(b)
  if (bufA.byteLength !== bufB.byteLength) return false
  let diff = 0
  for (let i = 0; i < bufA.byteLength; i++) {
    diff |= bufA[i]! ^ bufB[i]!
  }
  return diff === 0
}

/** The bytes as hex, in small letters. */
export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** The bytes of a hex text. Throws a `SyntaxError` for anything else. */
export function fromHex(text: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})*$/i.test(text)) throw new SyntaxError('this text is not hex')
  return Uint8Array.from({ length: text.length / 2 }, (_, at) => Number.parseInt(text.slice(at * 2, at * 2 + 2), 16))
}

const PIECE = 16_384

/** The bytes as base64. */
export function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const all = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  // In pieces: one letter at a time takes a lot of memory for a large file, and all at once is more than a call can take.
  for (let at = 0; at < all.length; at += PIECE) binary += String.fromCharCode(...all.subarray(at, at + PIECE))
  return btoa(binary)
}

/** The bytes as base64 for an address, a file name or a cookie: with `-` and `_`, and without `=` at the end. */
export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  return toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/** The bytes of a text from `toBase64` or `toBase64Url`. Throws a `SyntaxError` for anything else. */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  let binary: string
  try {
    binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  } catch {
    throw new SyntaxError('this text is not base64')
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/** The SHA-256 of a text or of bytes, as hex. */
export async function sha256(input: string | ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
  return toHex(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
}

const IV_BYTES = 12
const KEY_BYTES = 32

const messages = {
  SECRET_KEY_MISSING: 'the key that sealed this secret is not among your keys',
  SECRET_UNREADABLE: 'this secret can not be opened: it was changed, or belongs to something else',
}

/** A stored secret can't be opened. */
export class SecretBoxError extends Error {
  override readonly name = 'SecretBoxError'
  constructor(readonly code: keyof typeof messages) { super(messages[code]) }
}

export function isSecretBoxError(error: unknown): error is SecretBoxError {
  return error instanceof Error && error.name === 'SecretBoxError' && Object.hasOwn(messages, (error as { code?: string }).code ?? '')
}

export type SecretBoxOptions = {
  /** The name of the key that seals from now on. It is stored in front of each secret. */
  current: string
  /** Every key that has sealed something, by a name of yours: 32 random bytes as base64, from `openssl rand -base64 32`. */
  keys: Readonly<Record<string, string>>
}

/** What a secret belongs to, such as `connection:${id}`. Only the same text opens it, so a copied row is of no use to anybody else. */
export type SecretOwner = { for: string }

export type SecretBox = {
  /** The text to store. */
  seal(secret: string, owner: SecretOwner): Promise<string>
  /** The secret. Throws `SecretBoxError` when it can't be opened. */
  open(stored: string, owner: SecretOwner): Promise<string>
  /** The name of the key that sealed this text, or null for a text from `encryptSecret` of an earlier version. */
  keyOf(stored: string): string | null
}

/**
 * Keeps secrets in your database, such as the API key of a customer, so that somebody who reads the table can't use them. AES-256-GCM.
 * A stored secret is `<name of the key>.<base64>`, and says itself which key opens it.
 */
export function createSecretBox({ current, keys }: SecretBoxOptions): SecretBox {
  const raw = new Map(Object.entries(keys).map(([name, key]) => [name, keyBytes(name, key)]))
  if (!raw.has(current)) throw new TypeError(`there is no key with the name ${JSON.stringify(current)}`)

  /** Bound into the secret, so that nobody can swap the name of the key or the owner. */
  const bound = (name: string, owner: SecretOwner) => {
    if (typeof owner?.for !== 'string' || !owner.for) throw new TypeError('say what the secret belongs to, with { for }')
    return new TextEncoder().encode(JSON.stringify(['openprim-secret', name, owner.for]))
  }
  const keyOf = (stored: string) => {
    const at = stored.lastIndexOf('.')
    return at < 0 ? null : stored.slice(0, at)
  }

  return {
    keyOf,
    async seal(secret, owner) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
      const key = await importKey(raw.get(current)!, 'encrypt')
      const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bound(current, owner) }, key, new TextEncoder().encode(secret))
      const all = new Uint8Array(IV_BYTES + sealed.byteLength)
      all.set(iv)
      all.set(new Uint8Array(sealed), IV_BYTES)
      return `${current}.${toBase64Url(all)}`
    },
    async open(stored, owner) {
      const name = keyOf(stored)
      if (name === null) return openEarlier(stored, [raw.get(current)!, ...raw.values()])
      const key = raw.get(name)
      if (!key) throw new SecretBoxError('SECRET_KEY_MISSING')
      return open(stored.slice(name.length + 1), key, bound(name, owner))
    },
  }
}

function keyBytes(name: string, key: string): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer> | undefined
  try { bytes = fromBase64(key) } catch { /* said below, without the key */ }
  if (!name || bytes?.length !== KEY_BYTES) throw new TypeError(`the key ${JSON.stringify(name)} has to be 32 bytes as base64: openssl rand -base64 32`)
  return bytes
}

const importKey = (bytes: Uint8Array<ArrayBuffer>, usage: 'encrypt' | 'decrypt') => crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [usage])

async function open(text: string, key: Uint8Array<ArrayBuffer>, additionalData?: Uint8Array<ArrayBuffer>): Promise<string> {
  try {
    const all = fromBase64(text)
    const options = { name: 'AES-GCM', iv: all.subarray(0, IV_BYTES), ...(additionalData && { additionalData }) }
    return new TextDecoder().decode(await crypto.subtle.decrypt(options, await importKey(key, 'decrypt'), all.subarray(IV_BYTES)))
  } catch {
    throw new SecretBoxError('SECRET_UNREADABLE')
  }
}

/** Such a text names neither its key nor its owner, so every key is tried. */
async function openEarlier(text: string, keys: Uint8Array<ArrayBuffer>[]): Promise<string> {
  for (const key of keys.slice(0, -1)) {
    try { return await open(text, key) } catch { /* the next one */ }
  }
  return open(text, keys.at(-1)!)
}

async function importHmacKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages,
  )
}

/**
 * HMAC-SHA-256 of `message` under `secret`, returned as URL-safe base64 (no padding).
 * Fail-closed on minting: throws on an empty `secret` rather than signing under a weak key.
 */
export async function hmacSign(message: string, secret: string): Promise<string> {
  if (!secret) throw new Error('hmacSign: secret must be non-empty')
  const key = await importHmacKey(secret, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return toBase64Url(sig)
}

/**
 * Constant-time verify of an `hmacSign` signature over `message` under `secret`.
 * Fail-closed: returns false on an empty `secret` or any mismatch — never throws.
 * Comparison is timing-safe (recompute-and-compare via {@link timingSafeEqual}).
 */
export async function hmacVerify(
  message: string,
  secret: string,
  signature: string,
): Promise<boolean> {
  if (!secret) return false
  const expected = await hmacSign(message, secret)
  return timingSafeEqual(expected, signature)
}
