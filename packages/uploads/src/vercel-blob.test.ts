import { describe, expect, it, vi } from 'vitest'
import { runObjectStorageConformance } from './storage-conformance.js'
import { vercelBlob, type VercelBlobSdk } from './vercel-blob.js'

class BlobNotFoundError extends Error {}

/** A store in memory with the calls of `@vercel/blob`. */
function fakeSdk() {
  const files = new Map<string, { bytes: Uint8Array<ArrayBuffer>; contentType: string }>()
  const infoOf = (pathname: string) => {
    const file = files.get(pathname)
    if (!file) throw new BlobNotFoundError('The requested blob does not exist')
    return { pathname, size: file.bytes.length, etag: `"${file.bytes.length}"`, uploadedAt: new Date(0), contentType: file.contentType }
  }
  return {
    BlobNotFoundError,
    put: vi.fn<VercelBlobSdk['put']>(async (pathname, body, { contentType }) => {
      files.set(pathname, { bytes: new Uint8Array(await new Response(body).arrayBuffer()), contentType })
      return infoOf(pathname)
    }),
    get: vi.fn<VercelBlobSdk['get']>(async (pathname) => {
      const file = files.get(pathname)
      return file ? { stream: new Blob([file.bytes]).stream(), blob: infoOf(pathname) } : null
    }),
    head: vi.fn<VercelBlobSdk['head']>(async (pathname) => infoOf(pathname)),
    del: vi.fn<VercelBlobSdk['del']>(async (pathname) => {
      infoOf(pathname)
      files.delete(pathname)
    }),
    list: vi.fn<VercelBlobSdk['list']>(async ({ prefix = '', cursor = '0', limit = 1000 }) => {
      const found = [...files.keys()].filter((name) => name.startsWith(prefix)).sort()
      const end = Number(cursor) + limit
      return { blobs: found.slice(Number(cursor), end).map(infoOf), hasMore: end < found.length, cursor: String(end) }
    }),
  }
}

runObjectStorageConformance('vercel-blob', () => vercelBlob(fakeSdk()))

describe('vercelBlob', () => {
  it('keeps files private, under exactly the name you gave', async () => {
    const sdk = fakeSdk()
    await vercelBlob(sdk, { token: 'secret' }).put('a.png', new Uint8Array(1), { contentType: 'image/png', cacheControl: 'private, max-age=3600' })
    expect(sdk.put).toHaveBeenCalledWith('a.png', expect.any(Blob), {
      token: 'secret', access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'image/png', cacheControlMaxAge: 3600,
    })
    await vercelBlob(sdk).get('a.png')
    expect(sdk.get).toHaveBeenCalledWith('a.png', { access: 'private', useCache: false, headers: { 'accept-encoding': 'identity' } })
    await vercelBlob(sdk).put('b.png', new Uint8Array(1), { cacheControl: 'max-age=0' })
    expect(sdk.put.mock.lastCall![2].cacheControlMaxAge).toBe(60)
  })

  it('passes a stream on without reading it into memory, and counts it', async () => {
    const sdk = fakeSdk()
    expect(await vercelBlob(sdk).put('a', new Blob(['12345']).stream())).toMatchObject({ size: 5 })
    expect(sdk.put.mock.calls[0]![1]).toBeInstanceOf(ReadableStream)
  })

  it('refuses what it can not keep, and says what went wrong', async () => {
    const sdk = fakeSdk()
    const store = vercelBlob(sdk)
    await expect(store.put('a', new Uint8Array(1), { customMetadata: { owner: 'ann' } })).rejects.toMatchObject({ code: 'backend' })
    for (const key of ['', '../a', 'a/./b', 'a/%2e%2e/b', 'a%20b', '100%', 'a?b', 'a#b', 'a\\b', 'a\tb', 'a ', '/a', 'a//b', 'https://example.com/a', '\ud800']) {
      for (const call of [() => store.put(key, new Uint8Array(1)), () => store.get(key), () => store.head(key), () => store.delete(key)]) {
        await expect(call(), JSON.stringify(key)).rejects.toMatchObject({ code: 'invalid_key' })
      }
    }
    for (const call of [sdk.put, sdk.get, sdk.head, sdk.del]) expect(call).not.toHaveBeenCalled()
    for (const key of ['a b+c.png', "it's (1)!*.png", 'ä/ß/\u{1f600}.png']) {
      await store.put(key, new Uint8Array(1))
      expect(await store.get(key)).toMatchObject({ key, size: 1 })
    }
    sdk.head.mockRejectedValueOnce(new Error('This store has been suspended'))
    await expect(store.head('a')).rejects.toMatchObject({ code: 'backend', message: expect.stringContaining('suspended') })
  })
})
