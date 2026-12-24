import { describe, expect, it } from 'vitest'
import {
  createSecretBox,
  fromBase64,
  fromHex,
  hmacSign,
  hmacVerify,
  isSecretBoxError,
  sha256,
  timingSafeEqual,
  toBase64,
  toBase64Url,
  toHex,
} from './crypto'

const keyOf = (byte: number) => toBase64(new Uint8Array(32).fill(byte))

/** What `encryptSecret` of earlier versions stored: base64 of the IV and the ciphertext, bound to nothing. */
async function sealedEarlier(secret: string, keyText: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await crypto.subtle.importKey('raw', fromBase64(keyText), 'AES-GCM', false, ['encrypt'])
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(secret)))
  return toBase64(Uint8Array.from([...iv, ...sealed]))
}

describe('timingSafeEqual', () => {
  it('returns true for equal strings', () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true)
  })

  it('returns false for unequal same-length strings', () => {
    expect(timingSafeEqual('abc', 'abd')).toBe(false)
  })

  it('returns false on length mismatch without throwing', () => {
    expect(timingSafeEqual('short', 'much-longer')).toBe(false)
  })
})

describe('sha256', () => {
  it('returns the known SHA-256 hex digest', async () => {
    await expect(sha256('hello')).resolves.toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    )
  })
})

it('hashes bytes like the same bytes as text', async () => {
  const bytes = new TextEncoder().encode('hello')
  const expected = await sha256('hello')
  await expect(sha256(bytes)).resolves.toBe(expected)
  await expect(sha256(bytes.buffer)).resolves.toBe(expected)
  // A part of a longer buffer, and not the whole of it.
  await expect(sha256(new TextEncoder().encode('>hello<').subarray(1, 6))).resolves.toBe(expected)
})

describe('bytes as text', () => {
  const every = Uint8Array.from({ length: 256 }, (_, byte) => byte)

  it('gives back every byte', () => {
    expect(fromHex(toHex(every))).toEqual(every)
    expect(fromHex(toHex(every).toUpperCase())).toEqual(every)
    expect(fromBase64(toBase64(every))).toEqual(every)
    expect(fromBase64(toBase64Url(every))).toEqual(every)
    for (const size of [0, 1, 2, 3]) expect(fromBase64(toBase64Url(every.subarray(0, size)))).toEqual(every.subarray(0, size))
  })

  it('keeps a file that is longer than one piece', () => {
    const large = Uint8Array.from({ length: 16_384 * 2 + 5 }, (_, at) => at * 7)
    expect(fromBase64(toBase64(large))).toEqual(large)
    expect(toBase64(large)).toBe(Buffer.from(large).toString('base64'))
    expect(fromBase64(toBase64Url(large.subarray(1)))).toEqual(large.subarray(1))
  })

  it('writes what everybody else reads', () => {
    const bytes = new Uint8Array([0, 251, 255, 190])
    expect(toHex(bytes)).toBe('00fbffbe')
    expect(toHex(bytes.buffer)).toBe('00fbffbe')
    expect(toBase64(bytes)).toBe('APv/vg==')
    expect(toBase64Url(bytes)).toBe('APv_vg')
  })

  it.each(['0', '0g', '0x00', ' 00', '00\n'])('says that %j is not hex', (text) => {
    expect(() => fromHex(text)).toThrow(SyntaxError)
  })

  it.each(['a', 'ab=', 'a*bc', 'żółw'])('says that %j is not base64', (text) => {
    expect(() => fromBase64(text)).toThrow(SyntaxError)
  })
})

describe('createSecretBox', () => {
  const keys = { v1: keyOf(1), v2: keyOf(2) }
  const box = createSecretBox({ current: 'v2', keys })
  const owner = { for: 'connection:42' }
  const refused = (code: string) => (error: unknown) => isSecretBoxError(error) && error.code === code

  it('opens what it sealed, and names the key', async () => {
    const stored = await box.seal('sk-live-ż', owner)
    expect(stored).toMatch(/^v2\.[\w-]+$/)
    expect(stored).not.toBe(await box.seal('sk-live-ż', owner))
    expect(box.keyOf(stored)).toBe('v2')
    await expect(box.open(stored, owner)).resolves.toBe('sk-live-ż')
    await expect(box.open(await box.seal('', owner), owner)).resolves.toBe('')
  })

  it('still opens what an older key sealed, also when its name has a dot', async () => {
    const older = createSecretBox({ current: 'v1', keys: { v1: keyOf(1) } })
    await expect(box.open(await older.seal('secret', owner), owner)).resolves.toBe('secret')
    const dotted = createSecretBox({ current: '2026.12', keys: { '2026.12': keyOf(3) } })
    await expect(dotted.open(await dotted.seal('secret', owner), owner)).resolves.toBe('secret')
  })

  it('opens nothing for another owner, with another key or after a change', async () => {
    const stored = await box.seal('secret', owner)
    const flipped = stored.slice(0, -4) + (stored.at(-4) === 'A' ? 'B' : 'A') + stored.slice(-3)
    await expect(box.open(stored, { for: 'connection:43' })).rejects.toSatisfy(refused('SECRET_UNREADABLE'))
    await expect(box.open(stored.replace('v2.', 'v1.'), owner)).rejects.toSatisfy(refused('SECRET_UNREADABLE'))
    await expect(box.open(flipped, owner)).rejects.toSatisfy(refused('SECRET_UNREADABLE'))
    await expect(box.open('v2.', owner)).rejects.toSatisfy(refused('SECRET_UNREADABLE'))
    await expect(box.open(stored.replace('v2.', 'v3.'), owner)).rejects.toSatisfy(refused('SECRET_KEY_MISSING'))
    // Without the name of the key it looks like a text of an earlier version, and is none.
    await expect(box.open(stored.slice(3), owner)).rejects.toSatisfy(refused('SECRET_UNREADABLE'))
  })

  it('opens what encryptSecret stored, with whichever key it was', async () => {
    for (const key of [keys.v1, keys.v2]) {
      const stored = await sealedEarlier('secret', key)
      expect(box.keyOf(stored)).toBeNull()
      await expect(box.open(stored, owner)).resolves.toBe('secret')
    }
    await expect(box.open(await sealedEarlier('secret', keyOf(9)), owner)).rejects.toSatisfy(refused('SECRET_UNREADABLE'))
  })

  it('refuses a key that is missing or wrong when it is made, and does not print it', () => {
    expect(() => createSecretBox({ current: 'v3', keys })).toThrow(TypeError)
    for (const wrong of ['', 'too-short', '*', undefined]) {
      expect(() => createSecretBox({ current: 'v1', keys: { v1: wrong as string } })).toThrow('the key "v1" has to be 32 bytes')
    }
    expect(() => createSecretBox({ current: 'v1', keys: { v1: 'too-short' } })).not.toThrow('too-short')
  })

  it('wants to know what a secret belongs to', async () => {
    await expect(box.seal('secret', { for: '' })).rejects.toThrow(TypeError)
    await expect(box.seal('secret', undefined as never)).rejects.toThrow(TypeError)
  })
})

describe('hmacSign / hmacVerify', () => {
  it('verifies a signature it produced', async () => {
    const sig = await hmacSign('msg-1', 'secret-key')
    await expect(hmacVerify('msg-1', 'secret-key', sig)).resolves.toBe(true)
  })

  it('is deterministic for the same message + secret', async () => {
    const a = await hmacSign('msg-1', 'secret-key')
    const b = await hmacSign('msg-1', 'secret-key')
    expect(a).toBe(b)
  })

  it('returns a URL-safe base64 signature (no +/= chars)', async () => {
    const sig = await hmacSign('msg-1', 'secret-key')
    expect(sig).not.toMatch(/[+/=]/)
  })

  it('rejects a tampered message', async () => {
    const sig = await hmacSign('msg-1', 'secret-key')
    await expect(hmacVerify('msg-2', 'secret-key', sig)).resolves.toBe(false)
  })

  it('rejects verification under the wrong secret', async () => {
    const sig = await hmacSign('msg-1', 'secret-key')
    await expect(hmacVerify('msg-1', 'wrong-key', sig)).resolves.toBe(false)
  })

  it('rejects a forged/garbage signature', async () => {
    await expect(hmacVerify('msg-1', 'secret-key', 'not-a-real-sig')).resolves.toBe(false)
  })

  it('fail-closed: throws when signing under an empty secret', async () => {
    await expect(hmacSign('msg-1', '')).rejects.toThrow()
  })

  it('fail-closed: verify returns false (never throws) under an empty secret', async () => {
    const sig = await hmacSign('msg-1', 'secret-key')
    await expect(hmacVerify('msg-1', '', sig)).resolves.toBe(false)
  })
})
