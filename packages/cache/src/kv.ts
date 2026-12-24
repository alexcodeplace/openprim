import type { KVNamespace } from '@cloudflare/workers-types'
import { createCache, type CacheStore } from './index.js'

/** A cache in Cloudflare KV. KV keeps a value for at least 60 seconds, and refuses a shorter time with an error of its own. */
export function kvCache(kv: KVNamespace): CacheStore {
  return createCache({
    async get(key) {
      const value = await kv.get(key)
      return value ?? undefined
    },

    async set(key, value, ttlSeconds) {
      if (ttlSeconds !== undefined) {
        await kv.put(key, value, { expirationTtl: ttlSeconds })
        return
      }
      await kv.put(key, value)
    },

    async del(key) {
      await kv.delete(key)
    },
  })
}
