import { AwsV4Signer } from 'aws4fetch'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectMimeFromMagicBytes } from './magic-bytes'
import { InvalidPresignKeyError, presignR2Put } from './presign-s3compat' // gitleaks:allow
import { createR2Storage, type R2StorageBucket } from './storage-r2'

const CREDS = {
  endpoint: 'https://uploads.example.com',
  accessKeyId: 'test-access-key',
  secretAccessKey: 'test-secret-key',
  region: 'auto',
}

/** Checks a PUT as a bucket does: signs the request again with the headers that arrived, and compares the two signatures. */
async function bucketAccepts(signedUrl: string, arrived: Record<string, string>): Promise<boolean> {
  const url = new URL(signedUrl)
  const take = (name: string) => { const value = url.searchParams.get(name)!; url.searchParams.delete(name); return value }
  const [given, signedHeaders, datetime] = [take('X-Amz-Signature'), take('X-Amz-SignedHeaders'), take('X-Amz-Date')]
  for (const name of ['X-Amz-Algorithm', 'X-Amz-Credential']) take(name)
  const headers = new Headers()
  for (const name of signedHeaders.split(';')) if (name !== 'host') headers.set(name, arrived[name] ?? '')
  const again = await new AwsV4Signer({ ...CREDS, url: url.toString(), method: 'PUT', headers, datetime, service: 's3', signQuery: true, allHeaders: true }).sign()
  return again.url.searchParams.get('X-Amz-Signature') === given
}

afterEach(() => { vi.unstubAllGlobals() })

describe('@openprim/uploads/presign-s3compat', () => {
  it('signs the size, so the bucket refuses a body of another size', async () => {
    const { url, headers } = await presignR2Put(CREDS, 'users/u1/avatar.png', 'image/png', 900, { contentLength: 1024 })
    // The browser adds the size of the body by itself and refuses a script that does it.
    expect(headers).toEqual({ 'content-type': 'image/png' })
    await expect(bucketAccepts(url, { ...headers, 'content-length': '1024' })).resolves.toBe(true)
    for (const size of ['1025', '1023', '0', '5000000000']) {
      await expect(bucketAccepts(url, { ...headers, 'content-length': size })).resolves.toBe(false)
    }
    await expect(bucketAccepts(url, headers)).resolves.toBe(false)
    await expect(bucketAccepts(url, { 'content-type': 'text/html', 'content-length': '1024' })).resolves.toBe(false)
  })

  it('signs the size also where a Request loses it', async () => {
    vi.stubGlobal('Request', class extends Request {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        const headers = new Headers(init?.headers)
        headers.delete('content-length')
        super(input, { ...init, headers })
      }
    })
    const { url } = await presignR2Put(CREDS, 'a.png', 'image/png', 60, { contentLength: 9 })
    await expect(bucketAccepts(url, { 'content-type': 'image/png', 'content-length': '9' })).resolves.toBe(true)
    await expect(bucketAccepts(url, { 'content-type': 'image/png', 'content-length': '10' })).resolves.toBe(false)
  })

  it.each(['content-length', 'if-none-match', 'content-type'])('makes no URL where %s can not be signed', async (header) => {
    vi.stubGlobal('Headers', class extends Headers {
      constructor(init?: HeadersInit) { super(init); this.delete(header) }
    })
    const options = { contentLength: 9, createOnly: true }
    await expect(presignR2Put(CREDS, 'a.png', 'image/png', 60, options)).rejects.toMatchObject({ name: 'PresignHeaderError', header })
    const storage = createR2Storage({ bucket: {} as R2StorageBucket, presign: CREDS })
    await expect(storage.presignPut('a.png', { expiresIn: 60, contentType: 'image/png', ...options })).rejects.toMatchObject({ name: 'PresignHeaderError', header })
    // Without the promise there is nothing to miss.
    if (header !== 'content-type') await expect(presignR2Put(CREDS, 'a.png', 'image/png', 60)).resolves.toMatchObject({ method: 'PUT' })
  })

  it('signs that the key has to be empty, so the client can not leave the condition out', async () => {
    const { url, headers } = await presignR2Put(CREDS, 'users/u1/avatar.png', 'image/png', 900, { createOnly: true })
    expect(headers).toEqual({ 'content-type': 'image/png', 'if-none-match': '*' })
    await expect(bucketAccepts(url, headers)).resolves.toBe(true)
    await expect(bucketAccepts(url, { 'content-type': 'image/png' })).resolves.toBe(false)
    await expect(bucketAccepts(url, { ...headers, 'if-none-match': '"another"' })).resolves.toBe(false)
  })

  it('takes only a whole number of bytes, zero included', async () => {
    for (const contentLength of [-1, 1.5, NaN, Infinity, '9' as never]) {
      await expect(presignR2Put(CREDS, 'a.png', 'image/png', 60, { contentLength })).rejects.toBeInstanceOf(RangeError)
    }
    const { url } = await presignR2Put(CREDS, 'a.png', 'image/png', 60, { contentLength: 0 })
    await expect(bucketAccepts(url, { 'content-type': 'image/png', 'content-length': '0' })).resolves.toBe(true)
  })

  it('emits a single-key PUT URL with bounded expiry and signed Content-Type', async () => {
    const key = 'users/u1/avatar.png'
    const expiresIn = 900
    const contentType = 'image/png'

    const presigned = await presignR2Put(CREDS, key, contentType, expiresIn)
    const url = new URL(presigned.url)

    expect(presigned.method).toBe('PUT')
    expect(url.pathname).toBe(`/${key}`)
    expect(url.searchParams.get('X-Amz-Expires')).toBe(String(expiresIn))

    const signedHeaders = (url.searchParams.get('X-Amz-SignedHeaders') ?? '')
      .split(';')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
    expect(signedHeaders).toContain('content-type')
    expect(presigned.headers['content-type']).toBe(contentType)
  })

  it('rejects keys that would leave their folder or bucket', async () => {
    for (const key of ['users/u1/../u2/a.png', '../other-bucket/a.png', 'users/./a.png', '..']) {
      await expect(presignR2Put(CREDS, key, 'image/png', 60)).rejects.toBeInstanceOf(InvalidPresignKeyError)
    }
    const { url } = await presignR2Put(CREDS, 'users/u1/a..b/..hidden.png', 'image/png', 60)
    expect(new URL(url).pathname.endsWith('/users/u1/a..b/..hidden.png')).toBe(true)
  })

  it('rejects prefix/wildcard keys', async () => {
    await expect(presignR2Put(CREDS, 'users/*', 'image/png', 60)).rejects.toBeInstanceOf(
      InvalidPresignKeyError,
    )
    await expect(presignR2Put(CREDS, 'users/u1/', 'image/png', 60)).rejects.toBeInstanceOf(
      InvalidPresignKeyError,
    )
  })

  it('documents post-upload trust: declared Content-Type is not byte validation', async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
    const presigned = await presignR2Put(CREDS, 'obj.jpg', 'image/png', 120)
    expect(presigned.headers['content-type']).toBe('image/png')
    expect(detectMimeFromMagicBytes(jpegBytes)).toBe('image/jpeg')
  })
})
