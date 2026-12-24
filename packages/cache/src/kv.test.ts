import { it, expect, vi, beforeEach, afterEach, describe } from 'vitest'
import { kvCache } from './kv.js'

function createFakeKv() {
  const store = new Map<string, { value: string; expirationTtl?: number }>()
  return {
    store,
    async get(key: string, _type?: string) {
      const entry = store.get(key)
      return entry?.value ?? null
    },
    async put(
      key: string,
      value: string,
      options?: { expirationTtl?: number },
    ) {
      store.set(key, { value, expirationTtl: options?.expirationTtl })
    },
    async delete(key: string) {
      store.delete(key)
    },
  }
}

describe('kvCache', () => {
  it('kv.get null → undefined', async () => {
    const cache = kvCache(createFakeKv() as never)
    await expect(cache.get('missing')).resolves.toBeUndefined()
  })

  it('set + get round-trip', async () => {
    const kv = createFakeKv()
    const cache = kvCache(kv as never)
    await cache.set('k', 'v')
    await expect(cache.get('k')).resolves.toBe('v')
  })

  it('ttl → expirationTtl on put', async () => {
    const kv = createFakeKv()
    const put = vi.spyOn(kv, 'put')
    const cache = kvCache(kv as never)
    await cache.set('k', 'v', { ttl: 120 })
    expect(put).toHaveBeenCalledWith('k', '"v"', { expirationTtl: 120 })
  })

  it('del → kv.delete', async () => {
    const kv = createFakeKv()
    const del = vi.spyOn(kv, 'delete')
    const cache = kvCache(kv as never)
    await cache.del('k')
    expect(del).toHaveBeenCalledWith('k')
  })
})
