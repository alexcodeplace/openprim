import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ENDPOINT, KEYS, fakeS3 } from './fake-s3.js'
import { createUploads, isUploadError, UploadError, type FinishedUpload, type ReceiveUpload, type StartUpload } from './index.js'
import { s3 } from './s3.js'
import type { StorageAdapter } from './storage.js'
import { createMemoryStorage } from './storage-memory.js'

const secret = 'a secret with more than 32 characters'
const quota = { used: 0, limit: 10_000 }

/** The first bytes of a PNG with its measures, and then `more` bytes. */
function png(width: number, height: number, more = 0): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(33 + more)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  bytes[24] = 8
  bytes[25] = 6
  return bytes
}
const picture = png(640, 480)

let server: ReturnType<typeof fakeS3>
beforeEach(() => {
  server = fakeS3()
  vi.stubGlobal('fetch', server.fetch)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A store that has only what every store has, and takes uploads at the same addresses. */
function plainStorage(): StorageAdapter {
  const { readRange: _readRange, copy: _copy, ...storage } = s3({ endpoint: ENDPOINT, bucket: 'files', ...KEYS })
  return storage
}

describe.each([
  ['S3', () => s3({ endpoint: ENDPOINT, bucket: 'files', ...KEYS })],
  ['a store without readRange and copy', plainStorage],
])('an upload from the browser to %s', (_name, open) => {
  const keys = () => [...server.buckets.get('files')?.keys() ?? []]

  async function begin(more: Partial<StartUpload> = {}, body: Uint8Array<ArrayBuffer> = picture) {
    const storage = open()
    const uploads = createUploads({ storage, secret })
    const started = await uploads.start({ userId: 'ann', type: 'image/png', size: body.length, accept: ['image/png', 'image/jpeg'], maxBytes: 5000, quota, ...more })
    const send = (bytes: Uint8Array<ArrayBuffer> = body) => fetch(started.url, { method: 'PUT', headers: started.headers, body: bytes }).then(({ status }) => status)
    return { storage, uploads, ...started, send }
  }

  it('is checked, moved to a name that nobody can guess, and saved', async () => {
    const { uploads, ticket, send } = await begin()
    expect(await send()).toBe(200)
    const saved: FinishedUpload[] = []
    const file = await uploads.finish(ticket, { userId: 'ann', folder: 'logos', cacheControl: 'max-age=60', keep: async (each) => { saved.push(each) } })
    expect(file).toEqual({
      uploadId: expect.any(String), key: expect.stringMatching(/^logos\/[0-9a-f-]{36}\.png$/), type: 'image/png', size: picture.length, width: 640, height: 480,
    })
    expect(file.key).not.toContain(file.uploadId)
    expect(saved).toEqual([file])
    expect(keys()).toEqual([file.key])
    expect(server.buckets.get('files')?.get(file.key)?.headers).toEqual({ 'content-type': 'image/png', 'cache-control': 'max-age=60' })
  })

  it('takes only the size that was announced, once', async () => {
    const { send } = await begin()
    expect(await send(png(640, 480, 1))).toBe(403)
    expect(await send()).toBe(200)
    expect(await send()).toBe(412)
  })

  it('refuses before it hands out an address', async () => {
    for (const [more, code] of [
      [{ type: 'image/gif' }, 'wrong_type'], [{ type: 'image/svg+xml' }, 'wrong_type'], [{ type: '' }, 'wrong_type'],
      [{ size: 5001 }, 'too_large'], [{ maxBytes: Number.NaN }, 'too_large'],
      [{ size: 0 }, 'wrong_size'], [{ size: -1 }, 'wrong_size'], [{ size: 1.5 }, 'wrong_size'], [{ size: '33' as unknown as number }, 'wrong_size'],
      [{ quota: { used: 9_990, limit: 10_000 } }, 'quota'], [{ quota: { used: Number.NaN, limit: 10_000 } }, 'quota'],
    ] as const) await expect(begin(more), JSON.stringify(more)).rejects.toMatchObject({ code })
    await expect(begin({ userId: '' })).rejects.toBeInstanceOf(TypeError)
  })

  it('goes when the file is something else than it said', async () => {
    const page = new TextEncoder().encode('<!doctype html><script>alert(1)</script>')
    const { uploads, ticket, send } = await begin({}, page)
    expect(await send()).toBe(200)
    const keep = vi.fn()
    await expect(uploads.finish(ticket, { userId: 'ann', folder: 'logos', keep })).rejects.toMatchObject({ code: 'wrong_type', publicError: { status: 415 } })
    expect(keep).not.toHaveBeenCalled()
    expect(keys()).toEqual([])
  })

  it('goes when it can not be saved, and says why', async () => {
    const { uploads, ticket, send } = await begin()
    await send()
    await expect(uploads.finish(ticket, { userId: 'ann', folder: 'logos', keep: async () => { throw new Error('no room') } })).rejects.toThrow('no room')
    expect(keys()).toEqual([])
  })

  it('waits for the file, and can be tried again when the store is away', async () => {
    const { storage, uploads, ticket, send } = await begin()
    const finish = () => uploads.finish(ticket, { userId: 'ann', folder: 'logos', keep: () => undefined })
    await expect(finish()).rejects.toMatchObject({ code: 'not_found' })
    await send()
    for (const call of [storage.copy ? 'copy' : 'get', 'head'] as const) {
      const working = storage[call]
      Object.assign(storage, { [call]: async () => { throw new Error('away') } })
      await expect(finish()).rejects.toThrow('away')
      Object.assign(storage, { [call]: working })
    }
    await expect(finish()).resolves.toMatchObject({ type: 'image/png' })
    await expect(finish()).rejects.toMatchObject({ code: 'not_found' })
  })

  it('has one ID for a ticket, so that your table can take it once', async () => {
    const { uploads, ticket, send } = await begin()
    await send()
    const taken = new Set<string>()
    const finish = () => uploads.finish(ticket, { userId: 'ann', folder: 'logos', keep: async ({ uploadId }) => {
      if (taken.has(uploadId)) throw new Error('unique')
      taken.add(uploadId)
    } })
    const results = await Promise.allSettled([finish(), finish()])
    const kept = results.flatMap((each) => (each.status === 'fulfilled' ? [each.value.key] : []))
    expect(kept).toHaveLength(1)
    expect(keys()).toEqual(kept)
  })
})

describe('a ticket', () => {
  it('works for its user, for a day, with the same secret', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const storage = createMemoryStorage()
    const uploads = createUploads({ storage, secret })
    const { ticket, url } = await uploads.start({ userId: 'ann', type: 'image/png', size: picture.length, accept: ['image/png'], maxBytes: 5000, quota })
    await storage.put(/^memory:\/\/([^?]+)/.exec(url)![1]!, picture)
    const options = { userId: 'ann', folder: 'logos', keep: () => undefined }
    const refused = (text: string, more = {}, by = uploads) => expect(by.finish(text, { ...options, ...more })).rejects.toMatchObject({ code: 'invalid_ticket' })

    await refused(ticket, { userId: 'bob' })
    await refused(ticket, {}, createUploads({ storage, secret: 'another secret with more than 32 characters' }))
    const [body, signature] = ticket.split('.') as [string, string]
    const changed = btoa(atob(body).replace('"ann"', '"bob"')).replace(/=+$/, '')
    for (const text of ['', '.', body, `${body}.`, `.${signature}`, `${changed}.${signature}`, `${ticket}.x`, undefined as unknown as string]) {
      await refused(text, { userId: 'ann' })
    }
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000)
    await refused(ticket)
    vi.setSystemTime(Date.now() - 1000)
    await expect(uploads.finish(ticket, options)).resolves.toMatchObject({ width: 640 })
  })

  it('keeps a user ID in any language', async () => {
    const storage = createMemoryStorage()
    const uploads = createUploads({ storage, secret })
    const { ticket, url } = await uploads.start({ userId: 'Zoë 🙂', type: 'image/png', size: picture.length, accept: ['image/png'], maxBytes: 5000, quota })
    await storage.put(/^memory:\/\/([^?]+)/.exec(url)![1]!, picture)
    await expect(uploads.finish(ticket, { userId: 'Zoë 🙂', folder: 'logos', keep: () => undefined })).resolves.toMatchObject({ height: 480 })
  })
})

describe('a picture through the server', () => {
  function setup(more: Partial<ReceiveUpload> = {}) {
    const storage = createMemoryStorage()
    const keep = vi.fn<ReceiveUpload['keep']>()
    const options: ReceiveUpload = { folder: 'media', accept: ['image/png'], maxBytes: 5000, quota, keep, ...more }
    const keys = async () => (await storage.list()).objects.map(({ key }) => key)
    return { storage, keep, keys, receive: (request: Request) => createUploads({ storage }).receive(request, options) }
  }
  const post = (body: BodyInit, headers: Record<string, string>) => new Request('https://app.example.com/upload', { method: 'POST', body, headers })
  const raw = (bytes: Uint8Array<ArrayBuffer>, length = String(bytes.length)) => post(bytes, { 'content-length': length, 'content-type': 'image/png' })
  async function form(entries: [string, string | Blob][]) {
    const data = new FormData()
    for (const [name, value] of entries) data.append(name, value)
    const { headers, body } = new Response(data)
    const bytes = await new Response(body).arrayBuffer()
    return post(bytes, { 'content-type': headers.get('content-type')!, 'content-length': String(bytes.byteLength) })
  }

  it('is stored with the type that it has', async () => {
    const { storage, keep, keys, receive } = setup({ cacheControl: 'max-age=60' })
    const put = vi.spyOn(storage, 'put')
    const file = await receive(raw(picture))
    expect(file).toEqual({ key: expect.stringMatching(/^media\/[0-9a-f-]{36}\.png$/), type: 'image/png', size: picture.length, width: 640, height: 480 })
    expect(keep.mock.calls).toEqual([[file, {}]])
    expect(put.mock.calls[0]![2]).toEqual({ contentType: 'image/png', cacheControl: 'max-age=60' })
    expect(await keys()).toEqual([file.key])
  })

  it('counts the visitor before it is read', async () => {
    const check = vi.fn(async () => { throw new Error('too often') })
    const { keep, keys, receive } = setup({ visitorLimit: { check } })
    const request = raw(picture)
    await expect(receive(request)).rejects.toThrow('too often')
    expect(check).toHaveBeenCalledExactlyOnceWith(request, 'upload')
    expect(request.bodyUsed).toBe(false)
    expect(keep).not.toHaveBeenCalled()
    expect(await keys()).toEqual([])
  })

  it('can come in a form, with texts', async () => {
    const { keep, receive } = setup()
    const file = await receive(await form([
      ['alt', 'Our logo'], ['__proto__', 'x'], ['other', new Blob([])], ['file', new Blob([picture], { type: 'text/html' })],
    ]))
    expect(file).toMatchObject({ type: 'image/png', size: picture.length })
    expect(Object.entries(keep.mock.calls[0]![1])).toEqual([['alt', 'Our logo'], ['__proto__', 'x']])
  })

  it('is refused before it is read when it has no length, or too much of it', async () => {
    const { receive } = setup({ quota: { used: 0, limit: 4000 } })
    const pull = vi.fn()
    const request = (headers: Record<string, string>) => new Request('https://app.example.com/upload', {
      method: 'POST', headers, duplex: 'half', body: new ReadableStream({ pull }, { highWaterMark: 0 }),
    } as RequestInit)
    for (const [headers, code] of [
      [{}, 'no_length'], [{ 'content-length': '-1' }, 'no_length'], [{ 'content-length': '1e3' }, 'no_length'],
      [{ 'content-length': '0' }, 'wrong_size'], [{ 'content-length': '5001' }, 'too_large'], [{ 'content-length': '4001' }, 'quota'],
      [{ 'content-length': String(5001 + 64 * 1024), 'content-type': 'multipart/form-data; boundary=x' }, 'too_large'],
    ] as [Record<string, string>, string][]) await expect(receive(request(headers)), JSON.stringify(headers)).rejects.toMatchObject({ code })
    expect(pull).not.toHaveBeenCalled()
  })

  it('is refused when it is longer than it said, or something else', async () => {
    const { keep, keys, receive } = setup()
    await expect(receive(raw(png(1, 1, 5000), '100'))).rejects.toMatchObject({ code: 'too_large' })
    await expect(receive(await form([['file', new Blob([png(1, 1, 5000)])]]))).rejects.toMatchObject({ code: 'too_large' })
    const roomy = setup({ maxBytes: 200_000, quota: { used: 0, limit: 200_000 } })
    await expect(roomy.receive(await form([['alt', 'x'.repeat(70_000)], ['file', new Blob([picture])]]))).rejects.toMatchObject({ code: 'too_large' })
    expect(roomy.keep).not.toHaveBeenCalled()
    await expect(receive(raw(new TextEncoder().encode('<svg onload="alert(1)"/>')))).rejects.toMatchObject({ code: 'wrong_type' })
    await expect(receive(raw(new TextEncoder().encode('GIF89a......')))).rejects.toMatchObject({ code: 'wrong_type' })
    await expect(receive(await form([['alt', 'no file']]))).rejects.toMatchObject({ code: 'no_file' })
    await expect(receive(await form([['a', new Blob([picture])], ['b', new Blob([picture])]]))).rejects.toMatchObject({ code: 'no_file' })
    await expect(receive(post('not a form', { 'content-length': '10', 'content-type': 'multipart/form-data; boundary=x' }))).rejects.toMatchObject({ code: 'no_file' })
    expect(keep).not.toHaveBeenCalled()
    expect(await keys()).toEqual([])
  })

  it('goes when it can not be saved, and you get your own error', async () => {
    const { storage, keys, receive } = setup({ keep: async () => { throw new Error('no room') } })
    await expect(receive(raw(picture))).rejects.toThrow('no room')
    expect(await keys()).toEqual([])
    storage.delete = async () => { throw new Error('away') }
    await expect(receive(raw(picture))).rejects.toThrow('no room')
  })
})

describe('createUploads', () => {
  it('wants a long secret and a store with upload addresses', () => {
    const storage = createMemoryStorage()
    expect(() => createUploads({ storage, secret: 'short' })).toThrow(/32/)
    expect(() => createUploads({ storage, secret: undefined as unknown as string })).toThrow(/32/)
    expect(Object.keys(createUploads({ storage }))).toEqual(['receive'])
    const { presignPut: _presignPut, ...closed } = storage
    expect(() => createUploads({ storage: closed as StorageAdapter, secret })).toThrow(TypeError)
  })

  it('puts files only where you say, and not among those that wait', async () => {
    const storage = createMemoryStorage()
    const uploads = createUploads({ storage, secret })
    const { ticket, url } = await uploads.start({ userId: 'ann', type: 'image/png', size: picture.length, accept: ['image/png'], maxBytes: 5000, quota })
    await storage.put(/^memory:\/\/([^?]+)/.exec(url)![1]!, picture)
    for (const folder of ['', '/logos', 'logos/', 'a//b', '../logos', 'a/./b', 'uploads', 'uploads/ann']) {
      await expect(uploads.finish(ticket, { userId: 'ann', folder, keep: () => undefined }), folder).rejects.toBeInstanceOf(TypeError)
    }
    await expect(uploads.finish(ticket, { userId: 'ann', folder: 'teams/42/logos', keep: () => undefined })).resolves.toMatchObject({ key: expect.stringMatching(/^teams\/42\/logos\//) })
  })

  it('has errors that work across copies of the package', () => {
    expect(isUploadError(new UploadError('quota'))).toBe(true)
    expect(isUploadError(Object.assign(new Error('x'), { name: 'UploadError', code: 'quota' }))).toBe(true)
    for (const other of [undefined, null, 'quota', new Error('quota'), Object.assign(new Error('x'), { name: 'UploadError', code: 'constructor' })]) expect(isUploadError(other)).toBe(false)
  })
})
