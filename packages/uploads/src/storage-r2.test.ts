import { describe, it, expect, vi } from 'vitest'
import { runStorageConformance } from './storage-conformance.js'
import { createR2Storage, type R2StorageBucket } from './storage-r2.js'

/** Minimal in-memory R2Bucket double exposing exactly the surface the adapter consumes. */
function fakeR2Bucket(): R2StorageBucket {
  const map = new Map<string, { bytes: Uint8Array; contentType?: string; customMetadata?: Record<string, string> }>()
  const toBytes = async (v: unknown): Promise<Uint8Array> => {
    if (v instanceof Uint8Array) return v
    if (v instanceof ArrayBuffer) return new Uint8Array(v)
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
    if (typeof Blob !== 'undefined' && v instanceof Blob) return new Uint8Array(await v.arrayBuffer())
    const reader = (v as ReadableStream<Uint8Array>).getReader()
    const chunks: Uint8Array[] = []
    for (;;) { const { done, value } = await reader.read(); if (done) break; if (value) chunks.push(value) }
    const total = chunks.reduce((n, c) => n + c.length, 0)
    const out = new Uint8Array(total); let off = 0
    for (const c of chunks) { out.set(c, off); off += c.length }
    return out
  }
  const stream = (b: Uint8Array) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(b); c.close() } })
  return {
    async put(key, value, options) {
      const bytes = await toBytes(value)
      map.set(key, { bytes, contentType: options?.httpMetadata?.contentType, customMetadata: options?.customMetadata })
      return { key, size: bytes.length, etag: `"${bytes.length}"` }
    },
    async get(key, options) {
      const e = map.get(key)
      if (!e) return null
      const { offset, length } = options?.range ?? { offset: 0, length: e.bytes.length }
      if (options?.range && offset >= e.bytes.length) throw new Error('get: The requested range is not satisfiable (10039)')
      return { key, size: e.bytes.length, etag: `"${e.bytes.length}"`, httpMetadata: { contentType: e.contentType }, customMetadata: e.customMetadata, body: stream(e.bytes.slice(offset, offset + length)) }
    },
    async head(key) {
      const e = map.get(key)
      if (!e) return null
      return { key, size: e.bytes.length, etag: `"${e.bytes.length}"`, httpMetadata: { contentType: e.contentType }, customMetadata: e.customMetadata }
    },
    async delete(key) { map.delete(key) },
    async list(opts) {
      const prefix = opts?.prefix ?? ''
      const limit = opts?.limit ?? 1000
      const offset = opts?.cursor ? Number.parseInt(opts.cursor, 10) || 0 : 0
      const all = [...map.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
      const page = all.slice(offset, offset + limit)
      const next = offset + limit
      return { objects: page.map(([key, e]) => ({ key, size: e.bytes.length, etag: `"${e.bytes.length}"` })), truncated: next < all.length, cursor: next < all.length ? String(next) : undefined }
    },
  }
}

const PRESIGN = { endpoint: 'https://acct.r2.cloudflarestorage.com/bucket', accessKeyId: 'AK', secretAccessKey: 'SK' }

runStorageConformance('r2', () => createR2Storage({ bucket: fakeR2Bucket(), presign: PRESIGN }))

describe('createR2Storage specifics', () => {
  it('presignPut throws backend when no presign creds are supplied', async () => {
    const s = createR2Storage({ bucket: fakeR2Bucket() })
    await expect(s.presignPut('media/x', { expiresIn: 60 })).rejects.toMatchObject({ code: 'backend' })
  })

  it('presignPut signs the size and the empty key it was given', async () => {
    const s = createR2Storage({ bucket: fakeR2Bucket(), presign: PRESIGN })
    const signed = async (opts: object) => {
      const { url, headers } = await s.presignPut('media/x', { expiresIn: 60, contentType: 'image/png', ...opts })
      return { names: new URL(url).searchParams.get('X-Amz-SignedHeaders'), headers }
    }
    expect(await signed({ contentLength: 9, createOnly: true })).toEqual({
      names: 'content-length;content-type;host;if-none-match', headers: { 'content-type': 'image/png', 'if-none-match': '*' },
    })
    expect(await signed({})).toEqual({ names: 'content-type;host', headers: { 'content-type': 'image/png' } })
  })

  it('does not expose presignGet (public-bucket default)', () => {
    const s = createR2Storage({ bucket: fakeR2Bucket(), presign: PRESIGN })
    expect(s.presignGet).toBeUndefined()
  })
})

describe('optional native storage generations', () => {
  function fixture(version?: unknown, present = version !== undefined) {
    const pull = vi.fn()
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 })
    const object = { key: 'media/x', size: 3, etag: 'same-content-etag', ...(present ? { version: version as string } : {}) }
    const bucket = {
      put: vi.fn<R2StorageBucket['put']>().mockResolvedValue(object),
      get: vi.fn<R2StorageBucket['get']>().mockResolvedValue({ ...object, body }),
      head: vi.fn<R2StorageBucket['head']>().mockResolvedValue(object),
      list: vi.fn<R2StorageBucket['list']>().mockResolvedValue({ objects: [object], truncated: false }),
      delete: vi.fn<R2StorageBucket['delete']>().mockResolvedValue(undefined),
    }
    return { bucket, body, pull, cancel, storage: createR2Storage({ bucket }) }
  }

  it('preserves opaque values from each operation without probes, conversion or body reads', async () => {
    const version = 'native/opaque+generation= '
    const f = fixture(version)
    const input = new ReadableStream<Uint8Array>({ pull: f.pull }, { highWaterMark: 0 })
    expect(await f.storage.put('media/x', input)).toMatchObject({ version })
    expect(f.bucket.put).toHaveBeenCalledTimes(1)
    expect(f.bucket.put.mock.calls[0]![1]).toBe(input)
    expect(await f.storage.get('media/x')).toMatchObject({ version, body: f.body })
    expect((await f.storage.head('media/x'))?.version).toBe(version)
    expect((await f.storage.list()).objects[0]?.version).toBe(version)
    expect(f.bucket.get).toHaveBeenCalledExactlyOnceWith('media/x')
    expect(f.bucket.head).toHaveBeenCalledExactlyOnceWith('media/x')
    expect(f.bucket.list).toHaveBeenCalledTimes(1)
    expect(f.bucket.delete).not.toHaveBeenCalled()
    expect(f.pull).not.toHaveBeenCalled()
    expect(f.body.locked).toBe(false)
    expect(input.locked).toBe(false)
    expect(f.cancel).not.toHaveBeenCalled()
  })

  it('binds get metadata to its returned body even if HEAD would observe a newer overwrite', async () => {
    const f = fixture('read-generation')
    f.bucket.head.mockResolvedValue({ key: 'media/x', size: 3, etag: 'same-content-etag', version: 'later-generation' })
    const object = await f.storage.get('media/x')
    expect(object?.version).toBe('read-generation')
    expect(object?.body).toBe(f.body)
    expect(f.bucket.get).toHaveBeenCalledTimes(1)
    expect(f.bucket.head).not.toHaveBeenCalled()
    expect(f.bucket.list).not.toHaveBeenCalled()
    expect(f.pull).not.toHaveBeenCalled()
  })

  it('preserves distinct native write generations on a same-byte, same-ETag overwrite', async () => {
    const f = fixture('write-one')
    const bytes = new Uint8Array([1, 2, 3])
    const first = await f.storage.put('media/x', bytes)
    f.bucket.put.mockResolvedValue({ key: 'media/x', size: 3, etag: first.etag, version: 'write-two' })
    const second = await f.storage.put('media/x', bytes)
    expect([first.version, second.version]).toEqual(['write-one', 'write-two'])
    expect(first.etag).toBe(second.etag)
    expect(f.bucket.put).toHaveBeenCalledTimes(2)
    expect(f.bucket.head).not.toHaveBeenCalled()
    expect(f.bucket.get).not.toHaveBeenCalled()
  })

  it('leaves unsupported versions absent for existing native adapters', async () => {
    const f = fixture()
    const results = [
      await f.storage.put('media/x', new Uint8Array([1])),
      await f.storage.get('media/x'), await f.storage.head('media/x'),
      ...(await f.storage.list()).objects,
    ]
    for (const result of results) {
      expect(result?.version).toBeUndefined()
      expect(result).not.toHaveProperty('version')
    }
    expect(f.cancel).not.toHaveBeenCalled()
  })

  for (const operation of ['put', 'get', 'head', 'list'] as const) {
    it.each([undefined, '', null, 4, false, { privateValue: 'secret' }, ['secret']])(
      `rejects malformed ${operation} generation safely: %j`, async version => {
        const f = fixture(version, true)
        const action = operation === 'put' ? f.storage.put('media/x', f.body)
          : operation === 'list' ? f.storage.list() : f.storage[operation]('media/x')
        const error = await action.catch((error: unknown) => error)
        expect(error).toMatchObject({
          isStorageError: true, code: 'backend',
          message: 'Storage backend returned invalid generation metadata',
        })
        expect(Object.values(error as object)).not.toContain(version)
        expect(f.bucket[operation]).toHaveBeenCalledTimes(1)
        expect(f.bucket.put).toHaveBeenCalledTimes(operation === 'put' ? 1 : 0)
        expect(f.bucket.get).toHaveBeenCalledTimes(operation === 'get' ? 1 : 0)
        expect(f.bucket.head).toHaveBeenCalledTimes(operation === 'head' ? 1 : 0)
        expect(f.bucket.list).toHaveBeenCalledTimes(operation === 'list' ? 1 : 0)
        expect(f.pull).not.toHaveBeenCalled()
        expect(f.body.locked).toBe(false)
        expect(f.cancel).toHaveBeenCalledTimes(operation === 'get' ? 1 : 0)
      },
    )
  }

  it('preserves null absence and existing backend rejection identity', async () => {
    const f = fixture('native')
    f.bucket.get.mockResolvedValue(null)
    f.bucket.head.mockResolvedValue(null)
    expect(await f.storage.get('absent')).toBeNull()
    expect(await f.storage.head('absent')).toBeNull()
    const failure = new Error('existing backend failure')
    f.bucket.get.mockRejectedValue(failure)
    await expect(f.storage.get('media/x')).rejects.toBe(failure)
    expect(f.bucket.get).toHaveBeenCalledTimes(2)
  })
})

describe('rejected native response ownership', () => {
  function response(cancel: () => void | Promise<void>) {
    const pull = vi.fn()
    const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 })
    const bucket = fakeR2Bucket()
    const get = vi.spyOn(bucket, 'get').mockResolvedValue({ key: 'media/x', size: 1, etag: 'etag', version: '', body })
    const head = vi.spyOn(bucket, 'head')
    const list = vi.spyOn(bucket, 'list')
    const put = vi.spyOn(bucket, 'put')
    const remove = vi.spyOn(bucket, 'delete')
    return { storage: createR2Storage({ bucket }), get, head, list, put, remove, body, pull }
  }

  it('waits for cancellation of only the rejected response body before rejecting', async () => {
    let started!: () => void
    let release!: () => void
    const cancelling = new Promise<void>(resolve => { started = resolve })
    const cancelled = new Promise<void>(resolve => { release = resolve })
    const cancel = vi.fn(() => { started(); return cancelled })
    const f = response(cancel)
    let settled = false
    const pending = f.storage.get('media/x').catch((error: unknown) => { settled = true; return error })
    await cancelling
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(settled).toBe(false)
    expect(f.pull).not.toHaveBeenCalled()
    release()
    expect(await pending).toMatchObject({ isStorageError: true, code: 'backend', message: 'Storage backend returned invalid generation metadata' })
    expect(f.get).toHaveBeenCalledExactlyOnceWith('media/x')
    expect(f.head).not.toHaveBeenCalled()
    expect(f.list).not.toHaveBeenCalled()
    expect(f.put).not.toHaveBeenCalled()
    expect(f.remove).not.toHaveBeenCalled()
    expect(f.body.locked).toBe(false)
  })

  it.each(['sync', 'async'] as const)('reports %s cancellation failure safely without exposing native context', async mode => {
    const secret = new Error('private native cleanup context')
    const cancel = vi.fn(() => { if (mode === 'sync') throw secret; return Promise.reject(secret) })
    const f = response(cancel)
    await expect(f.storage.get('media/x')).rejects.toMatchObject({
      isStorageError: true, code: 'backend', message: 'Storage backend response body cleanup failed',
    })
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(f.get).toHaveBeenCalledTimes(1)
    expect(f.head).not.toHaveBeenCalled()
    expect(f.list).not.toHaveBeenCalled()
    expect(f.put).not.toHaveBeenCalled()
    expect(f.remove).not.toHaveBeenCalled()
    expect(f.pull).not.toHaveBeenCalled()
  })

  for (const operation of ['put', 'get', 'head', 'list'] as const) {
    it.each([undefined, false, 0, 'private-invalid-ack', []])(
      `rejects non-object ${operation} acknowledgements with a safe typed error: %j`, async acknowledgement => {
        const bucket = fakeR2Bucket()
        const call = vi.spyOn(bucket, operation).mockResolvedValue(acknowledgement as never)
        const storage = createR2Storage({ bucket })
        const inputCancel = vi.fn()
        const body = new ReadableStream<Uint8Array>({ cancel: inputCancel }, { highWaterMark: 0 })
        const action = operation === 'put' ? storage.put('media/x', body)
          : operation === 'list' ? storage.list() : storage[operation]('media/x')
        await expect(action).rejects.toMatchObject({
          isStorageError: true, code: 'backend', message: 'Storage backend returned invalid generation metadata',
        })
        expect(call).toHaveBeenCalledTimes(1)
        expect(inputCancel).not.toHaveBeenCalled()
        expect(body.locked).toBe(false)
      },
    )
  }

  it.each(['put', 'list'] as const)('rejects a null %s acknowledgement while get/head null still mean absence', async operation => {
    const bucket = fakeR2Bucket()
    vi.spyOn(bucket, operation).mockResolvedValue(null as never)
    const storage = createR2Storage({ bucket })
    const action = operation === 'put' ? storage.put('media/x', new Uint8Array()) : storage.list()
    await expect(action).rejects.toMatchObject({ isStorageError: true, code: 'backend' })
  })

  it.each([null, undefined, false, 0, 'private-invalid-ack'])('rejects malformed list entries safely: %j', async acknowledgement => {
    const bucket = fakeR2Bucket()
    vi.spyOn(bucket, 'list').mockResolvedValue({ objects: [acknowledgement as never], truncated: false })
    await expect(createR2Storage({ bucket }).list()).rejects.toMatchObject({ isStorageError: true, code: 'backend' })
  })
})
