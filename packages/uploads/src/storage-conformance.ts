import { describe, it, expect } from 'vitest'
import { isStorageError, type ObjectStorageAdapter, type StorageAdapter } from './storage.js'

async function readStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}

/**
 * What every store has to do, also one that can not hand out upload addresses.
 * `makeAdapter` returns a FRESH empty adapter per call.
 */
export function runObjectStorageConformance(name: string, makeAdapter: () => ObjectStorageAdapter): void {
  describe(`ObjectStorageAdapter conformance — ${name}`, () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5])

    it('put→get round-trips the body and reports size/etag', async () => {
      const s = makeAdapter()
      const put = await s.put('media/a.bin', bytes, { contentType: 'application/octet-stream' })
      expect(put.key).toBe('media/a.bin')
      expect(put.size).toBe(5)
      expect(put.etag).toBeTruthy()
      const got = await s.get('media/a.bin')
      expect(got).not.toBeNull()
      expect(await readStream(got!.body)).toEqual(bytes)
      expect(got!.contentType).toBe('application/octet-stream')
    })

    it('get/head return null for an absent key (no enumeration oracle, never throw)', async () => {
      const s = makeAdapter()
      expect(await s.get('media/missing')).toBeNull()
      expect(await s.head('media/missing')).toBeNull()
    })

    it('head returns metadata without a body', async () => {
      const s = makeAdapter()
      await s.put('media/b.bin', bytes)
      const head = await s.head('media/b.bin')
      expect(head?.size).toBe(5)
      expect((head as unknown as { body?: unknown }).body).toBeUndefined()
    })

    it('delete is idempotent (absent key resolves, never throws)', async () => {
      const s = makeAdapter()
      await s.put('media/c.bin', bytes)
      await s.delete('media/c.bin')
      await expect(s.delete('media/c.bin')).resolves.toBeUndefined()
      expect(await s.get('media/c.bin')).toBeNull()
    })

    it('list paginates by prefix + cursor', async () => {
      const s = makeAdapter()
      await s.put('media/1', bytes)
      await s.put('media/2', bytes)
      await s.put('other/3', bytes)
      const page1 = await s.list({ prefix: 'media/', limit: 1 })
      expect(page1.objects).toHaveLength(1)
      expect(page1.cursor).toBeTruthy()
      const page2 = await s.list({ prefix: 'media/', limit: 1, cursor: page1.cursor })
      expect(page2.objects).toHaveLength(1)
      const keys = [page1.objects[0]!.key, page2.objects[0]!.key].sort()
      expect(keys).toEqual(['media/1', 'media/2'])
    })

    it('takes every kind of body, also an empty one, and replaces what was there', async () => {
      const s = makeAdapter()
      const bodies = {
        buffer: () => bytes.slice().buffer,
        view: () => new DataView(new Uint8Array([0, ...bytes, 0]).buffer, 1, 5),
        blob: () => new Blob([bytes]),
        stream: () => new Blob([bytes]).stream(),
      }
      for (const [kind, body] of Object.entries(bodies)) {
        expect((await s.put(`media/${kind}`, body())).size, kind).toBe(5)
        expect(await readStream((await s.get(`media/${kind}`))!.body), kind).toEqual(bytes)
      }
      expect((await s.put('media/blob', new Uint8Array(0))).size).toBe(0)
      expect((await s.head('media/blob'))?.size).toBe(0)
      expect(await readStream((await s.get('media/blob'))!.body)).toEqual(new Uint8Array(0))
    })

    it('does not take the type from the body, because a browser wrote it', async () => {
      const s = makeAdapter()
      await s.put('media/page', new Blob(['<p>'], { type: 'text/html' }))
      expect((await s.head('media/page'))?.contentType).not.toBe('text/html')
    })

    it('readRange reads a part, when the store has it', async () => {
      const s = makeAdapter()
      if (!s.readRange) return
      await s.put('media/r.bin', bytes)
      expect(await s.readRange('media/r.bin', 0, 3)).toEqual(new Uint8Array([1, 2, 3]))
      expect(await s.readRange('media/r.bin', 3, 100)).toEqual(new Uint8Array([4, 5]))
      expect(await s.readRange('media/r.bin', 5, 1)).toEqual(new Uint8Array(0))
      expect(await s.readRange('media/missing', 0, 3)).toBeNull()
      await expect(s.readRange('media/r.bin', -1, 3)).rejects.toBeInstanceOf(RangeError)
      await expect(s.readRange('media/r.bin', 0, 0)).rejects.toBeInstanceOf(RangeError)
    })

    it('copy gives the copy its own type, when the store has it', async () => {
      const s = makeAdapter()
      if (!s.copy) return
      await s.put('media/from.bin', bytes, { contentType: 'text/html', customMetadata: { note: 'old' } })
      expect(await s.copy('media/from.bin', 'media/to.png', { contentType: 'image/png' })).toBe(true)
      const copied = await s.get('media/to.png')
      expect(copied).toMatchObject({ size: 5, contentType: 'image/png' })
      expect(copied?.customMetadata ?? {}).toEqual({})
      expect(await readStream(copied!.body)).toEqual(bytes)
      expect(await s.copy('media/missing', 'media/other.png')).toBe(false)
      expect(await s.head('media/other.png')).toBeNull()
    })
  })
}

/** The whole contract of a StorageAdapter: all of the above, and addresses that a browser can upload to. */
export function runStorageConformance(name: string, makeAdapter: () => StorageAdapter): void {
  runObjectStorageConformance(name, makeAdapter)

  describe(`StorageAdapter conformance — ${name}`, () => {
    it('presignPut rejects a non-exact key with code invalid_key', async () => {
      const s = makeAdapter()
      await expect(s.presignPut('media/*', { expiresIn: 60 })).rejects.toSatisfy(
        (e: unknown) => isStorageError(e) && e.code === 'invalid_key',
      )
    })

    it('presignPut rejects a non-positive expiry', async () => {
      const s = makeAdapter()
      await expect(s.presignPut('media/ok', { expiresIn: 0 })).rejects.toBeInstanceOf(RangeError)
    })

    it('presignPut takes the size of the file, and only as a whole number of bytes', async () => {
      const s = makeAdapter()
      expect((await s.presignPut('media/ok', { expiresIn: 60, contentLength: 1024 })).method).toBe('PUT')
      for (const contentLength of [-1, 1.5, NaN, Infinity]) {
        await expect(s.presignPut('media/ok', { expiresIn: 60, contentLength })).rejects.toBeInstanceOf(RangeError)
      }
    })

    it('presignPut hands the client the header that keeps createOnly', async () => {
      const s = makeAdapter()
      expect((await s.presignPut('media/ok', { expiresIn: 60, createOnly: true })).headers).toMatchObject({ 'if-none-match': '*' })
      expect((await s.presignPut('media/ok', { expiresIn: 60 })).headers).not.toHaveProperty('if-none-match')
    })

    it('presignPut returns a bounded PUT capability for an exact key', async () => {
      const s = makeAdapter()
      const url = await s.presignPut('media/ok.bin', { expiresIn: 120, contentType: 'image/png' })
      expect(url.method).toBe('PUT')
      expect(url.expiresIn).toBe(120)
      expect(url.url).toBeTruthy()
    })
  })
}
