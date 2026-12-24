import type { Redis } from 'ioredis'
import { createCache, type CacheBackend, type CacheStore } from './index.js'
import type { RefreshLock } from './shared.js'

/** A cache in Redis. */
export function redisCache(client: Redis): CacheStore {
  return createCache(backendOf(client))
}

/** What `createSharedCache` needs from one Redis: `createSharedCache({ ...sharedRedis(redis), namespace })`. */
export function sharedRedis(client: Redis): { backend: CacheBackend; lock: RefreshLock } {
  return { backend: backendOf(client), lock: lockOf(client) }
}

function backendOf(client: Redis): CacheBackend {
  return {
    async get(key) {
      const value = await client.get(key)
      return value ?? undefined
    },

    async set(key, value, ttlSeconds) {
      if (ttlSeconds !== undefined) {
        await client.set(key, value, 'EX', ttlSeconds)
        return
      }
      await client.set(key, value)
    },

    async del(key) {
      await client.del(key)
    },
  }
}

/** GET and DEL run as one step, so the lock cannot change hands between the comparison and the delete. */
const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`

/**
 * Refresh lock on one Redis primary: `SET key token PX ttl NX`, and a compare-and-delete script. A failover can lose the
 * lock, which costs one more load.
 */
function lockOf(client: Redis): RefreshLock {
  return {
    async acquire(key, token, ttlMs) {
      return (await client.set(key, token, 'PX', ttlMs, 'NX')) === 'OK'
    },

    async release(key, token) {
      await client.eval(RELEASE_SCRIPT, 1, key, token)
    },
  }
}
