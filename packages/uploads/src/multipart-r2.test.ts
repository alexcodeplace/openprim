import { describe, expect, it, vi } from 'vitest'
import type { R2Bucket } from '@cloudflare/workers-types'
import { type R2MultipartBucket, type R2MultipartHandle, r2Multipart } from './multipart-r2'
import type { MultipartUploadReference, MultipartUploadedPart } from './multipart-storage'

// Type-level compatibility with the real provider binding, not just our fake.
function acceptsNativeBinding(bucket: R2Bucket): Parameters<typeof r2Multipart>[0] { return bucket }
void acceptsNativeBinding

function fixture() {
  const reference = { key: 'private/owner/file.bin', uploadId: 'native-upload-id' }
  const part = { partNumber: 1, etag: 'opaque/provider+etag=' }
  const handle = {
    ...reference,
    uploadPart: vi.fn<R2MultipartHandle['uploadPart']>().mockResolvedValue(part),
    complete: vi.fn<R2MultipartHandle['complete']>().mockResolvedValue({ key: reference.key, size: 7, etag: 'complete-etag' }),
    abort: vi.fn<R2MultipartHandle['abort']>().mockResolvedValue(undefined),
  }
  const bucket = {
    createMultipartUpload: vi.fn<R2MultipartBucket['createMultipartUpload']>().mockResolvedValue(handle),
    resumeMultipartUpload: vi.fn<R2MultipartBucket['resumeMultipartUpload']>().mockReturnValue(handle),
  }
  return { reference, part, handle, bucket, storage: r2Multipart(bucket) }
}

describe('native multipart R2 storage', () => {
  it('creates one exact key with preserved options, returning only the stable reference', async () => {
    const f = fixture()
    const options = { contentType: 'video/mp4', cacheControl: 'private, no-store', customMetadata: { assetId: 'fixture' } }
    expect(await f.storage.create(f.reference.key, options)).toEqual(f.reference)
    expect(f.bucket.createMultipartUpload).toHaveBeenCalledExactlyOnceWith(f.reference.key, {
      httpMetadata: { contentType: options.contentType, cacheControl: options.cacheControl }, customMetadata: options.customMetadata,
    })
    expect(f.bucket.createMultipartUpload.mock.calls[0]![1]?.customMetadata).not.toBe(options.customMetadata)
    expect(f.bucket.resumeMultipartUpload).not.toHaveBeenCalled()
  })

  it('does not invent options when none were supplied', async () => {
    const f = fixture()
    await f.storage.create(f.reference.key)
    expect(f.bucket.createMultipartUpload).toHaveBeenCalledExactlyOnceWith(f.reference.key, undefined)
  })

  it('passes the exact stream to native upload without reading, buffering or probing it', async () => {
    const f = fixture()
    const pull = vi.fn()
    const body = new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 })
    expect(await f.storage.uploadPart(f.reference, 1, body)).toEqual(f.part)
    expect(f.bucket.resumeMultipartUpload).toHaveBeenCalledExactlyOnceWith(f.reference.key, f.reference.uploadId)
    expect(f.handle.uploadPart).toHaveBeenCalledExactlyOnceWith(1, body)
    expect(pull).not.toHaveBeenCalled()
    expect(body.locked).toBe(false)
    expect(f.bucket.createMultipartUpload).not.toHaveBeenCalled()
  })

  it('accepts the native maximum part number without adding a read', async () => {
    const f = fixture()
    f.handle.uploadPart.mockResolvedValue({ partNumber: 10000, etag: 'last' })
    const body = new Uint8Array([1])
    expect(await f.storage.uploadPart(f.reference, 10000, body)).toEqual({ partNumber: 10000, etag: 'last' })
    expect(f.handle.uploadPart).toHaveBeenCalledExactlyOnceWith(10000, body)
  })

  it('completes an exact ordered receipt list and never mutates the caller array', async () => {
    const f = fixture()
    const parts = Object.freeze([Object.freeze(f.part), Object.freeze({ partNumber: 2, etag: 'second' })])
    expect(await f.storage.complete(f.reference, parts)).toEqual({ key: f.reference.key, size: 7, etag: 'complete-etag' })
    expect(f.handle.complete).toHaveBeenCalledExactlyOnceWith(parts)
    const forwarded = f.handle.complete.mock.calls[0]![0]
    expect(forwarded).not.toBe(parts)
    expect(forwarded[0]).not.toBe(parts[0])
    expect(f.handle.abort).not.toHaveBeenCalled()
  })

  it('waits for explicit abort acknowledgement and does not delete a completed object', async () => {
    const f = fixture()
    let release!: () => void
    f.handle.abort.mockReturnValue(new Promise<void>(resolve => { release = resolve }))
    let done = false
    const pending = f.storage.abort(f.reference).then(() => { done = true })
    await Promise.resolve()
    expect(done).toBe(false)
    release()
    await pending
    expect(done).toBe(true)
    expect(f.handle.abort).toHaveBeenCalledTimes(1)
    expect(f.handle.complete).not.toHaveBeenCalled()
  })

  it.each(['', 'prefix/', 'wild*card', 'query?key', null, 4])('rejects invalid create key before native calls: %s', async key => {
    const f = fixture()
    await expect(f.storage.create(key as string)).rejects.toMatchObject({ code: 'invalid_reference', operation: 'create' })
    expect(f.bucket.createMultipartUpload).not.toHaveBeenCalled()
  })

  it.each([null, {}, { key: 'x', uploadId: '' }, { key: 'x', uploadId: ' ' }, { key: 'x/', uploadId: 'id' }, { key: 'x', uploadId: 1 }])('rejects invalid reference before resume: %s', async ref => {
    const f = fixture()
    await expect(f.storage.uploadPart(ref as MultipartUploadReference, 1, new Uint8Array())).rejects.toMatchObject({ code: 'invalid_reference' })
    await expect(f.storage.complete(ref as MultipartUploadReference, [f.part])).rejects.toMatchObject({ code: 'invalid_reference' })
    await expect(f.storage.abort(ref as MultipartUploadReference)).rejects.toMatchObject({ code: 'invalid_reference' })
    expect(f.bucket.resumeMultipartUpload).not.toHaveBeenCalled()
  })

  it.each([0, -1, 1.2, NaN, Infinity, 10001])('rejects invalid part number before native calls: %s', async value => {
    const f = fixture()
    await expect(f.storage.uploadPart(f.reference, value, new Uint8Array())).rejects.toMatchObject({ code: 'invalid_part' })
    expect(f.bucket.resumeMultipartUpload).not.toHaveBeenCalled()
  })

  it.each([
    [], null, [{ partNumber: 1, etag: '' }], [{ partNumber: 0, etag: 'x' }],
    [{ partNumber: 2, etag: 'x' }, { partNumber: 1, etag: 'y' }],
    [{ partNumber: 1, etag: 'x' }, { partNumber: 1, etag: 'y' }],
    [{ partNumber: 10001, etag: 'x' }], [null],
  ])('rejects invalid completion without silently sorting/filtering it: %s', async parts => {
    const f = fixture()
    await expect(f.storage.complete(f.reference, parts as unknown as MultipartUploadedPart[])).rejects.toMatchObject({ code: 'invalid_completion' })
    expect(f.bucket.resumeMultipartUpload).not.toHaveBeenCalled()
    expect(f.handle.complete).not.toHaveBeenCalled()
  })

  it('rejects more than 10000 part receipts before calling native completion', async () => {
    const f = fixture()
    await expect(f.storage.complete(f.reference, Array.from({ length: 10001 }, (_, i) => ({ partNumber: i + 1, etag: 'x' })))).rejects.toMatchObject({ code: 'invalid_completion' })
    expect(f.bucket.resumeMultipartUpload).not.toHaveBeenCalled()
  })

  it.each(['create', 'uploadPart', 'complete', 'abort'] as const)('never retries or leaks a native %s failure', async operation => {
    const f = fixture()
    const secretFailure = new Error('private provider credential context')
    if (operation === 'create') f.bucket.createMultipartUpload.mockRejectedValue(secretFailure)
    else f.handle[operation].mockRejectedValue(secretFailure)
    const action = operation === 'create' ? f.storage.create(f.reference.key)
      : operation === 'uploadPart' ? f.storage.uploadPart(f.reference, 1, new Uint8Array([1]))
      : operation === 'complete' ? f.storage.complete(f.reference, [f.part]) : f.storage.abort(f.reference)
    await expect(action).rejects.toMatchObject({ isMultipartStorageError: true, code: 'backend', operation })
    const recorded = operation === 'create' ? f.bucket.createMultipartUpload : f.handle[operation]
    expect(recorded).toHaveBeenCalledTimes(1)
    if (operation !== 'abort') expect(f.handle.abort).not.toHaveBeenCalled()
  })

  it('does not invent pending existence from a resumed handle or recreate an absent upload', async () => {
    const f = fixture()
    f.handle.uploadPart.mockRejectedValue(new Error('NoSuchUpload'))
    await expect(f.storage.uploadPart(f.reference, 1, new Uint8Array())).rejects.toMatchObject({ code: 'backend', operation: 'uploadPart' })
    expect(f.bucket.createMultipartUpload).not.toHaveBeenCalled()
    expect(f.handle.abort).not.toHaveBeenCalled()
  })

  it('refuses a mismatched resumed key before the operation', async () => {
    const f = fixture()
    f.bucket.resumeMultipartUpload.mockReturnValue({ ...f.handle, key: 'foreign/key' })
    await expect(f.storage.complete(f.reference, [f.part])).rejects.toMatchObject({ code: 'backend' })
    expect(f.handle.complete).not.toHaveBeenCalled()
  })

  it('refuses a malformed create acknowledgement', async () => {
    const f = fixture()
    f.bucket.createMultipartUpload.mockResolvedValue({ ...f.handle, uploadId: '' })
    await expect(f.storage.create(f.reference.key)).rejects.toMatchObject({ code: 'backend', operation: 'create' })
    expect(f.handle.abort).not.toHaveBeenCalled()
  })

  it.each([{ partNumber: 2, etag: 'other' }, { partNumber: 1, etag: '' }])('refuses malformed acknowledged part: %s', async result => {
    const f = fixture(); f.handle.uploadPart.mockResolvedValue(result)
    await expect(f.storage.uploadPart(f.reference, 1, new Uint8Array())).rejects.toMatchObject({ code: 'backend' })
  })

  it.each([{ key: 'other', size: 7, etag: 'x' }, { key: 'private/owner/file.bin', size: -1, etag: 'x' }, { key: 'private/owner/file.bin', size: 7, etag: '' }])('never adopts malformed completion metadata: %s', async result => {
    const f = fixture(); f.handle.complete.mockResolvedValue(result)
    await expect(f.storage.complete(f.reference, [f.part])).rejects.toMatchObject({ code: 'backend', operation: 'complete' })
    expect(f.handle.abort).not.toHaveBeenCalled()
  })

  it('rejects an incomplete binding at factory construction', () => {
    expect(() => r2Multipart({} as R2MultipartBucket)).toThrowError('Native multipart storage binding is required')
  })
})

describe('multipart native generations', () => {
  it('forwards the completion generation from its one native acknowledgement', async () => {
    const f = fixture()
    const result = { key: f.reference.key, size: 7, etag: 'complete-etag', version: 'native/completion+1=' }
    f.handle.complete.mockResolvedValue(result)
    expect(await f.storage.complete(f.reference, [f.part])).toEqual(result)
    expect(f.handle.complete).toHaveBeenCalledTimes(1)
    expect(f.bucket.resumeMultipartUpload).toHaveBeenCalledTimes(1)
    expect(f.bucket.createMultipartUpload).not.toHaveBeenCalled()
    expect(f.handle.abort).not.toHaveBeenCalled()
  })

  it('does not invent a generation for an older native completion', async () => {
    const f = fixture()
    const result = await f.storage.complete(f.reference, [f.part])
    expect(result.version).toBeUndefined()
    expect(result).not.toHaveProperty('version')
  })

  it.each([undefined, '', null, 3, false, { secret: 'private' }, ['private']])('rejects malformed completion versions safely: %j', async version => {
    const f = fixture()
    f.handle.complete.mockResolvedValue({ key: f.reference.key, size: 7, etag: 'etag', version: version as string })
    await expect(f.storage.complete(f.reference, [f.part])).rejects.toMatchObject({
      isMultipartStorageError: true, code: 'backend', operation: 'complete',
      message: 'Multipart complete returned inconsistent metadata',
    })
    expect(f.handle.complete).toHaveBeenCalledTimes(1)
    expect(f.bucket.resumeMultipartUpload).toHaveBeenCalledTimes(1)
    expect(f.bucket.createMultipartUpload).not.toHaveBeenCalled()
    expect(f.handle.abort).not.toHaveBeenCalled()
  })
})

describe('malformed native multipart completion shapes', () => {
  it.each([null, undefined, false, 0, 'private-invalid-ack', []])('fails safely without retry, abort or rollback: %j', async acknowledgement => {
    const f = fixture()
    f.handle.complete.mockResolvedValue(acknowledgement as never)
    await expect(f.storage.complete(f.reference, [f.part])).rejects.toMatchObject({
      isMultipartStorageError: true, code: 'backend', operation: 'complete',
      message: 'Multipart complete returned inconsistent metadata',
    })
    expect(f.handle.complete).toHaveBeenCalledTimes(1)
    expect(f.bucket.resumeMultipartUpload).toHaveBeenCalledTimes(1)
    expect(f.bucket.createMultipartUpload).not.toHaveBeenCalled()
    expect(f.handle.abort).not.toHaveBeenCalled()
  })
})
