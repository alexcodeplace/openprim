import { expect, it, vi } from 'vitest'
import { aggregateHealth } from '@openprim/util/health'
import { cacheHealth } from './health.js'
import { createCache, type CacheBackend } from './index.js'
import { createMemoryBackend } from './memory.js'

const probe = (backend: CacheBackend) => aggregateHealth([cacheHealth(createCache(backend))])

it('is ok on a backend that works, also for two at once, and leaves nothing behind', async () => {
  const backend = createMemoryBackend()
  const set = vi.spyOn(backend, 'set')
  const both = await Promise.all([probe(backend), probe(backend)])
  expect(both.map(({ status }) => status)).toEqual(['ok', 'ok'])
  const keys = set.mock.calls.map(([key]) => key)
  expect(new Set(keys).size).toBe(2)
  for (const key of keys) expect(await backend.get(key)).toBeUndefined()
  // Less than 60 seconds is an error on Cloudflare KV.
  expect(set.mock.calls.every(([, , ttl]) => ttl === 60)).toBe(true)
})

it('is degraded when the backend forgets what it was given', async () => {
  const backend: CacheBackend = { get: async () => undefined, set: async () => undefined, del: async () => undefined }
  await expect(probe(backend)).resolves.toMatchObject({ status: 'degraded' })
})

it('is down when the backend fails, and keeps its error to itself', async () => {
  const backend: CacheBackend = {
    get: async () => undefined, del: async () => undefined, set: async () => { throw new Error('redis://default:s3cr3t@cache.internal:6379') },
  }
  const health = await probe(backend)
  expect(health).toMatchObject({ status: 'down', checks: [{ name: 'cache', detail: 'check failed' }] })
  expect(JSON.stringify(health)).not.toContain('s3cr3t')
})

it('is still ok when only the deletion fails', async () => {
  const backend = createMemoryBackend()
  vi.spyOn(backend, 'del').mockRejectedValue(new Error('del failed'))
  await expect(probe(backend)).resolves.toMatchObject({ status: 'ok' })
})
