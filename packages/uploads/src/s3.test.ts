import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ENDPOINT, KEYS, fakeS3 } from './fake-s3.js'
import { s3, type S3Options } from './s3.js'
import { runStorageConformance } from './storage-conformance.js'

let server: ReturnType<typeof fakeS3>
beforeEach(() => {
  server = fakeS3()
  vi.stubGlobal('fetch', server.fetch)
})
afterEach(() => vi.unstubAllGlobals())

const open = (options: Partial<S3Options> = {}) => s3({ endpoint: ENDPOINT, bucket: 'files', ...KEYS, ...options })

runStorageConformance('s3', () => open())

describe('s3', () => {
  it('keeps names with any character apart', async () => {
    const store = open()
    const names = ['a b+c.png', 'a%20b+c.png', "it's (1)!*.png", 'ä/ß/\u{1f600}.png', 'a//b', '<&>"\r.txt', '...', 'a?b#c']
    for (const [index, name] of names.entries()) await store.put(name, new Uint8Array(index + 1))
    for (const [index, name] of names.entries()) expect((await store.head(name))?.size, name).toBe(index + 1)
    expect((await store.list()).objects.map(({ key }) => key).sort()).toEqual([...names].sort())
    expect((await store.list({ prefix: 'a b+' })).objects.map(({ key }) => key)).toEqual(['a b+c.png'])
  })

  it('refuses a name that a URL would change, before it asks', async () => {
    const store = open()
    for (const key of ['', '..', '../other-bucket/x', 'a/../b', 'a/./b', '\ud800']) {
      const calls = [store.put(key, new Uint8Array(1)), store.get(key), store.head(key), store.delete(key), store.copy(key, 'a'), store.copy('a', key),
        store.readRange(key, 0, 1), store.presignPut(key, { expiresIn: 60 }), store.presignGet(key, { expiresIn: 60 })]
      for (const result of await Promise.allSettled(calls)) expect(result).toMatchObject({ status: 'rejected', reason: { code: 'invalid_key' } })
    }
    expect(server.requests).toEqual([])
  })

  it('keeps the type, the cache header and metadata', async () => {
    const store = open()
    await store.put('a.png', new Uint8Array(3), { contentType: 'image/png', cacheControl: 'max-age=60', customMetadata: { Owner: 'ann' } })
    expect(await store.head('a.png')).toEqual({ key: 'a.png', size: 3, etag: 'e3', contentType: 'image/png', customMetadata: { owner: 'ann' }, uploadedAt: Date.UTC(2026, 11, 24) })
    expect(server.buckets.get('files')?.get('a.png')?.headers['cache-control']).toBe('max-age=60')
    await expect(store.put('b.png', new Uint8Array(3), { customMetadata: { note: 'grün' } })).rejects.toMatchObject({ code: 'backend' })
  })

  it('reads a stream up to its limit, and has none for a Blob', async () => {
    const store = open({ maxStreamBytes: 4 })
    expect(await store.put('a', new Blob(['1234']).stream())).toMatchObject({ size: 4 })
    await expect(store.put('b', new Blob(['12345']).stream())).rejects.toMatchObject({ code: 'backend', message: expect.stringContaining('maxStreamBytes') })
    expect(await store.put('c', new Blob(['12345']))).toMatchObject({ size: 5 })
    expect(await store.head('b')).toBeNull()
  })

  it('hands out addresses that S3 takes, for this file only', async () => {
    const store = open()
    const upload = await store.presignPut('new/a b.png', { expiresIn: 60, contentType: 'image/png', contentLength: 3, createOnly: true })
    const send = (body: string, headers = upload.headers) => fetch(upload.url, { method: 'PUT', headers, body }).then(({ status }) => status)
    expect(await send('1234')).toBe(403)
    expect(await send('123', { ...upload.headers, 'content-type': 'text/html' })).toBe(403)
    expect(await send('123')).toBe(200)
    expect(await send('456')).toBe(412)
    const { url } = await store.presignGet('new/a b.png', { expiresIn: 60 })
    expect(await (await fetch(url)).text()).toBe('123')
    expect((await fetch(url.replace('a%20b', 'c'))).status).toBe(403)
  })

  it('says what S3 answered, also when only the bucket is missing', async () => {
    const lost = open({ bucket: 'missing-bucket' })
    for (const call of [() => lost.get('a'), () => lost.put('a', new Uint8Array(1)), () => lost.delete('a'), () => lost.list(), () => lost.copy('a', 'b')]) {
      await expect(call()).rejects.toMatchObject({ code: 'backend', message: expect.stringMatching(/404 NoSuchBucket .* missing-bucket/) })
    }
    const stranger = open({ secretAccessKey: 'wrong' })
    await expect(stranger.get('a')).rejects.toMatchObject({ code: 'backend', message: expect.stringContaining('403 SignatureDoesNotMatch') })
    await expect(stranger.head('a')).rejects.toMatchObject({ code: 'backend' })
  })

  it('does not follow S3 to another address', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 307, headers: { location: 'https://elsewhere.example.com' } }))
    vi.stubGlobal('fetch', fetch)
    await expect(open().get('a')).rejects.toMatchObject({ code: 'backend', message: expect.stringContaining('307') })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ redirect: 'manual' }))
  })

  it('stops waiting for an answer, but not for the file', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let signal: AbortSignal | null | undefined
      vi.stubGlobal('fetch', (_request: Request, init: RequestInit) => new Promise((_resolve, reject) => {
        signal = init.signal
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      }))
      const waiting = expect(open().get('a')).rejects.toMatchObject({ code: 'backend', message: expect.stringContaining('too long') })
      await vi.waitFor(() => expect(signal).toBeDefined())
      await vi.advanceTimersByTimeAsync(20_000)
      await waiting

      vi.stubGlobal('fetch', async (_request: Request, init: RequestInit) => {
        signal = init.signal
        return new Response('abc', { headers: { etag: '"a"', 'content-length': '3' } })
      })
      const file = await open().get('a')
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(signal?.aborted).toBe(false)
      expect(await new Response(file!.body).text()).toBe('abc')
    } finally {
      vi.useRealTimers()
    }
  })

  it('notices a copy that failed after S3 said 200', async () => {
    vi.stubGlobal('fetch', async () => new Response('<?xml version="1.0"?>\n  <Error><Code>InternalError</Code></Error>'))
    await expect(open().copy('a', 'b')).rejects.toMatchObject({ code: 'backend', message: expect.stringContaining('InternalError') })
  })

  it('finds the range in the answer of a store that knows no ranges', async () => {
    vi.stubGlobal('fetch', async () => new Response('abcdef'))
    expect(new TextDecoder().decode((await open().readRange('a', 2, 3))!)).toBe('cde')
  })

  it.each([
    ['a page of a proxy', '<html><body>hello</body></html>'],
    ['the same page again', '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>7</NextContinuationToken></ListBucketResult>'],
    ['more pages without a way to them', '<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>'],
    ['a file without a size', '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>a</Key></Contents></ListBucketResult>'],
  ])('refuses a list that is %s', async (_name, answer) => {
    vi.stubGlobal('fetch', async () => new Response(answer))
    await expect(open().list({ cursor: '7' })).rejects.toMatchObject({ code: 'backend' })
  })

  it('wants an address without a path, and https outside your own network', () => {
    for (const endpoint of ['http://localhost:9000', 'http://127.0.0.1:9000', 'http://[::1]:9000', 'http://minio:9000', 'https://id.r2.cloudflarestorage.com/']) {
      expect(() => open({ endpoint })).not.toThrow()
    }
    for (const endpoint of ['', 's3.example.com', 'http://s3.example.com', 'https://s3.example.com/files', 'https://id:secret@s3.example.com', 'https://s3.example.com?a=b', 'ftp://minio', 'http://[2001:db8::1]:9000']) {
      expect(() => open({ endpoint }), endpoint).toThrow(TypeError)
    }
    for (const wrong of [{ bucket: 'a/b' }, { bucket: '..' }, { bucket: '' }, { region: '' }, { accessKeyId: '' }, { secretAccessKey: '' }]) {
      expect(() => open(wrong)).toThrow(TypeError)
    }
  })
})
