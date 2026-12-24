import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { pglite } from '@openprim/db/pglite'
import type { PostgresTransaction } from '@openprim/db'
import { postgresStorage, postgresStorageSchema, pushPostgresStorageSchema, uploadStorageObjects } from './storage-postgres.js'
import { isStorageError, type StorageBody, type ObjectStorageAdapter } from './storage.js'

let db: ReturnType<typeof pglite<typeof postgresStorageSchema>>
beforeAll(async () => { db = pglite(postgresStorageSchema); await pushPostgresStorageSchema(db) })
beforeEach(async () => { await db.execute(sql`TRUNCATE upload_storage_object`) })
afterAll(async () => { await db?.$client.close() })
const make = (namespace = 'reference', maxObjectBytes = 1024): ObjectStorageAdapter => postgresStorage(db, { namespace, maxObjectBytes })
async function bytes(store: ObjectStorageAdapter, key: string): Promise<Uint8Array | null> {
  const value = await store.get(key)
  return value === null ? null : new Uint8Array(await new Response(value.body).arrayBuffer())
}
const body = new Uint8Array([0, 1, 2, 127, 128, 254, 255])

describe('native PostgreSQL object storage', () => {
  it('stores actual binary bytes with matching metadata and preserves them across adapter construction', async () => {
    const store = make(), original = new Uint8Array(body)
    const options = { contentType: 'image/png', cacheControl: 'private, no-store', customMetadata: { source: 'original' } }
    const saved = store.put('media/image.png', original, options)
    original[0] = 99; options.customMetadata.source = 'mutated'
    const receipt = await saved
    expect(receipt).toMatchObject({ key: 'media/image.png', size: 7 })
    expect(receipt.etag).toMatch(/^[a-f0-9]{64}$/)
    expect(await bytes(make(), 'media/image.png')).toEqual(body)
    expect(await bytes(make('reference', 1), 'media/image.png')).toEqual(body)
    const head = await store.head('media/image.png')
    expect(head).toMatchObject({ ...receipt, contentType: 'image/png', customMetadata: { source: 'original' }, uploadedAt: expect.any(Number) })
    expect(head).not.toHaveProperty('body')
    head!.customMetadata!.source = 'another caller'
    expect((await store.head('media/image.png'))?.customMetadata).toEqual({ source: 'original' })
    expect('presignPut' in store).toBe(false)
    await pushPostgresStorageSchema(db)
    expect(await bytes(make(), 'media/image.png')).toEqual(body)
  })
  it('round-trips all original body variants without including a view buffer outside its bounds', async () => {
    const view = new DataView(new Uint8Array([99, 1, 2, 3, 88]).buffer, 1, 3)
    const inputs: StorageBody[] = [new Uint8Array([1,2,3]), new Uint8Array([1,2,3]).buffer, view,
      new Blob([new Uint8Array([1,2,3])]), new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); controller.enqueue(new Uint8Array([2,3])); controller.close() } })]
    for (const [index, input] of inputs.entries()) {
      const key = 'body/' + index
      expect((await make().put(key, input)).size).toBe(3)
      expect(await bytes(make(), key)).toEqual(new Uint8Array([1,2,3]))
    }
    await make().put('empty', new Uint8Array())
    expect((await make().head('empty'))?.size).toBe(0)
    expect(await bytes(make(), 'empty')).toEqual(new Uint8Array())
  })
  it('captures namespace/capacity and scopes every read, list and deletion before effects', async () => {
    const config = { namespace: 'one', maxObjectBytes: 1024 }, one = postgresStorage(db, config), two = make('two')
    config.namespace = 'two'; config.maxObjectBytes = 1
    await one.put('same-key', body); await two.put('same-key', new Uint8Array([5]))
    expect(await bytes(one, 'same-key')).toEqual(body)
    expect(await bytes(two, 'same-key')).toEqual(new Uint8Array([5]))
    expect(await make('absent').get('same-key')).toBeNull()
    expect(await make('absent').head('same-key')).toBeNull()
    expect((await make('absent').list()).objects).toEqual([])
    await one.delete('same-key'); await one.delete('same-key')
    expect(await one.get('same-key')).toBeNull()
    expect(await bytes(two, 'same-key')).toEqual(new Uint8Array([5]))
  })
  it('paginates metadata only with literal percent/underscore prefixes and exact stable cursors', async () => {
    const store = make()
    for (const key of ['media/1', 'media/2', 'media/é', 'media%/1', 'media_/1', 'other/1']) await store.put(key, body)
    const first = await store.list({ prefix: 'media/', limit: 2 })
    expect(first.objects.map(item => item.key)).toEqual(['media/1','media/2'])
    expect(first.cursor).toBe('media/2')
    expect(first.objects.some(item => 'body' in item)).toBe(false)
    const last = await store.list({ prefix: 'media/', limit: 2, cursor: first.cursor })
    expect(last.objects.map(item => item.key)).toEqual(['media/é']); expect(last.cursor).toBeUndefined()
    expect((await store.list({ prefix: 'media%' })).objects.map(item => item.key)).toEqual(['media%/1'])
    expect((await store.list({ prefix: 'media_' })).objects.map(item => item.key)).toEqual(['media_/1'])
    await expect(store.list({ prefix: 'media/', cursor: 'other/1' })).rejects.toSatisfy(isStorageError)
  })
  it('cancels excessive or non-byte streams before any native object write', async () => {
    let cancelled = 0
    const excessive = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(8)) }, cancel() { cancelled++ } })
    await expect(make('limits', 7).put('too-large', excessive)).rejects.toSatisfy(isStorageError)
    expect(cancelled).toBe(1); expect(excessive.locked).toBe(false)
    const invalid = new ReadableStream({ start(controller) { controller.enqueue('private invalid body') }, cancel() { cancelled++ } })
    await expect(make().put('invalid', invalid)).rejects.toSatisfy((error: unknown) => isStorageError(error) && !error.message.includes('private'))
    expect(cancelled).toBe(2)
    const emptyChunk = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array()) }, cancel() { cancelled++ } })
    await expect(make().put('empty-chunk', emptyChunk)).rejects.toSatisfy(isStorageError)
    expect(cancelled).toBe(3)
    await expect(make('limits', 2).put('blob', new Blob([body]))).rejects.toSatisfy(isStorageError)
    expect(await db.select().from(uploadStorageObjects)).toHaveLength(0)
  })
  it('rejects invalid options and query fields without coercion, wildcard grants or raw context disclosure', async () => {
    for (const maxObjectBytes of [0, -1, 1.5, NaN, Infinity, 16777217]) expect(() => postgresStorage(db, { namespace: 'ok', maxObjectBytes })).toThrow()
    for (const namespace of ['', 'a b', '../other', 'x'.repeat(65)]) expect(() => postgresStorage(db, { namespace, maxObjectBytes: 100 })).toThrow()
    for (const key of ['', 'media/*', 'media/?', 'media/', ' key', 'key ', '\u0000private', '\ud800', 'x'.repeat(513)]) {
      await expect(make().put(key, body)).rejects.toSatisfy((error: unknown) => isStorageError(error) && error.code === 'invalid_key' && !error.message.includes('private'))
    }
    await expect(make().put('meta', body, { customMetadata: JSON.parse('{"__proto__":"private"}') })).rejects.toSatisfy(isStorageError)
    await expect(make().put('meta', body, { contentType: 'image/png\r\nprivate: value' })).rejects.toSatisfy(isStorageError)
    for (const limit of [0, -1, 1.5, 1001, NaN]) await expect(make().list({ limit })).rejects.toSatisfy(isStorageError)
    expect(await db.select().from(uploadStorageObjects)).toHaveLength(0)
  })
  it('participates in a genuine caller rollback and never persists partial object metadata', async () => {
    let escaped: ObjectStorageAdapter | undefined
    await expect(db.transaction(async tx => {
      escaped = postgresStorage(tx, { namespace: 'atomic', maxObjectBytes: 1024 })
      await escaped.put('rollback', body)
      expect(await bytes(escaped, 'rollback')).toEqual(body)
      throw new Error('deliberate caller rollback')
    })).rejects.toThrow('deliberate caller rollback')
    expect(await make('atomic').get('rollback')).toBeNull()
    await expect(escaped!.put('after-lifetime', body)).rejects.toMatchObject({ name: 'TransactionCapabilityError' })
  })
  it('fails on corrupt stored byte identity instead of returning an empty or successful object', async () => {
    const store = make(); await store.put('integrity', body)
    await db.update(uploadStorageObjects).set({ etag: '0'.repeat(64) }).where(eq(uploadStorageObjects.key, 'integrity'))
    await expect(store.get('integrity')).rejects.toSatisfy((error: unknown) => isStorageError(error) && error.code === 'backend')
  })
})
