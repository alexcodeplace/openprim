import { it, expect, vi } from 'vitest'
import { redisCache, sharedRedis } from './redis.js'

function createFakeRedis() {
  const store = new Map<string, { value: string; ex?: number }>()
  return {
    store,
    async get(key: string) {
      return store.get(key)?.value ?? null
    },
    async set(key: string, value: string, mode?: 'EX', ttl?: number) {
      if (mode === 'EX') {
        store.set(key, { value, ex: ttl })
        return 'OK'
      }
      store.set(key, { value })
      return 'OK'
    },
    async del(key: string) {
      return store.delete(key) ? 1 : 0
    },
  }
}

it('redis.get null → undefined', async () => {
  const cache = redisCache(createFakeRedis() as never)
  await expect(cache.get('missing')).resolves.toBeUndefined()
})

it('set + get round-trip without ttl', async () => {
  const redis = createFakeRedis()
  const set = vi.spyOn(redis, 'set')
  const cache = redisCache(redis as never)
  await cache.set('k', 'v')
  expect(set).toHaveBeenCalledWith('k', '"v"')
  await expect(cache.get('k')).resolves.toBe('v')
})

it('ttl → client.set with EX', async () => {
  const redis = createFakeRedis()
  const set = vi.spyOn(redis, 'set')
  const cache = redisCache(redis as never)
  await cache.set('k', 'v', { ttl: 60 })
  expect(set).toHaveBeenCalledWith('k', '"v"', 'EX', 60)
})

it('del → client.del', async () => {
  const redis = createFakeRedis()
  const del = vi.spyOn(redis, 'del')
  const cache = redisCache(redis as never)
  await cache.del('k')
  expect(del).toHaveBeenCalledWith('k')
})

it('acquire → SET key token PX ttl NX, true only for OK', async () => {
  const set = vi.fn().mockResolvedValueOnce('OK').mockResolvedValueOnce(null)
  const { lock } = sharedRedis({ set } as never)
  await expect(lock.acquire('k', 'token-a', 1_500)).resolves.toBe(true)
  await expect(lock.acquire('k', 'token-b', 1_500)).resolves.toBe(false)
  expect(set.mock.calls).toEqual([
    ['k', 'token-a', 'PX', 1_500, 'NX'],
    ['k', 'token-b', 'PX', 1_500, 'NX'],
  ])
})

it('release → one script that compares the token and deletes, with the key as KEYS[1]', async () => {
  const evalScript = vi.fn(async (_script: string, _numkeys: number, _key: string, _token: string) => 0)
  const { lock } = sharedRedis({ eval: evalScript } as never)
  await expect(lock.release('k', 'token-a')).resolves.toBeUndefined()
  expect(evalScript).toHaveBeenCalledTimes(1)
  const [script, ...args] = evalScript.mock.calls[0]!
  expect(args).toEqual([1, 'k', 'token-a'])
  expect(script).toMatch(/if redis\.call\('GET', KEYS\[1\]\) == ARGV\[1\] then\s+return redis\.call\('DEL', KEYS\[1\]\)/)
})

it('a failing client rejects acquire and release', async () => {
  const down = async () => { throw new Error('connection refused') }
  const { lock } = sharedRedis({ set: down, eval: down } as never)
  await expect(lock.acquire('k', 'token-a', 1_500)).rejects.toThrow('connection refused')
  await expect(lock.release('k', 'token-a')).rejects.toThrow('connection refused')
})
